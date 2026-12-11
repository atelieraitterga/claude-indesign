import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { runJsx } from "./applescript.js";

export const VERSION = "0.1.0";

function asText(value) {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

// InDesign kennt keinen Sitzungszustand zwischen Aufrufen, und die Bridge legt
// nie selbst ein Dokument an. Also klärt `status` vor jedem Eingriff, woran
// gearbeitet wird — der einzige Aufruf ohne Zieldokument.
const STATUS_JSX = `
  var out = { app: app.name, version: app.version, documents: [] };
  for (var i = 0; i < app.documents.length; i++) {
    var d = app.documents[i];
    var page = d.documentPreferences;
    out.documents[i] = {
      name: d.name,
      index: i,
      front: i === 0,
      path: __idPath(d),
      workingCopy: __idIsWorkingCopy(d.name),
      saved: d.saved,
      modified: d.modified,
      pages: d.pages.length,
      widthMm: Math.round(toMm(page.pageWidth) * 100) / 100,
      heightMm: Math.round(toMm(page.pageHeight) * 100) / 100,
      facingPages: page.facingPages,
      bleedTopMm: Math.round(toMm(page.documentBleedTopOffset) * 100) / 100
    };
  }
  return out;
`;

export function createServer() {
  const server = new McpServer({ name: "indesign-mcp", version: VERSION });

  server.registerTool(
    "ping",
    {
      title: "Ping",
      description:
        "Returns version and platform. Checks that the bridge is reachable; does not touch InDesign.",
    },
    async () => ({
      content: [
        {
          type: "text",
          text: `indesign-mcp ${VERSION} — ${process.platform} — node ${process.version}`,
        },
      ],
    }),
  );

  server.registerTool(
    "status",
    {
      title: "Status",
      description:
        "Lists the running InDesign version and every open document: name, path, page count, size in millimetres, bleed, and whether it is a working copy. The only call without a target document. Call it first in every session, because run_jsx needs its target by name.",
    },
    async () => asText(await runJsx(STATUS_JSX, { undoName: "Claude: Status" })),
  );

  server.registerTool(
    "run_jsx",
    {
      title: "Run ExtendScript",
      description: [
        "Runs ExtendScript in the running InDesign, live on an open document.",
        "",
        "Writes go to the document you name. It is changed in place and is not saved for you,",
        "so an unsaved document is fine. The response always names the document that was worked on.",
        "",
        "Set `working_copy: true` to work on a copy instead: the bridge creates `<name>--claude.indd`",
        "next to the original, opens it and works there, and the original stays untouched.",
        "Moving work back into the original is manual; there is no tool for it.",
        "",
        "The code is a function body: `return` delivers the result, which comes back as JSON.",
        "ExtendScript is ES3: no JSON, no Object.keys, no forEach, no trim, no arrow functions.",
        "",
        "Available from the prelude:",
        "- `doc()`: the target document.",
        "- `mm(v)`, `toMm(v)`, `pt(v)`: millimetres <-> points.",
        "- `mmBounds(x, y, w, h)`: geometricBounds in InDesign order, all in mm.",
        "",
        "Each call is a single named undo step: one Cmd+Z reverts exactly that call.",
        "A running script cannot be cancelled from outside, so prefer one larger script over many small ones.",
      ].join("\n"),
      inputSchema: {
        code: z.string().describe("ExtendScript function body. `return` delivers the result."),
        document: z
          .string()
          .describe(
            "Target document name including extension, exactly as `status` reports it. Required: there is no 'front document', the designer may switch freely.",
          ),
        undo_name: z
          .string()
          .describe(
            "What this call does, as one action: 'Align captions'. Shown in InDesign's Edit menu after the prefix 'Claude: '.",
          ),
        working_copy: z
          .boolean()
          .optional()
          .describe(
            "Leave unset to change the named document itself. true redirects writes to `<name>--claude.indd`, leaving the original untouched; the document must have been saved once so the copy has a place to go.",
          ),
      },
    },
    // Der Präfix ist die Schutzleistung der Benennung: im Bearbeiten-Menü steht
    // auf einen Blick, ob der nächste ⌘Z Handarbeit oder Agentenarbeit trifft.
    async ({ code, document, undo_name, working_copy }) =>
      asText(
        await runJsx(code, {
          document,
          workingCopy: working_copy === true,
          undoName: `Claude: ${undo_name}`,
        }),
      ),
  );

  return server;
}

export async function main() {
  await createServer().connect(new StdioServerTransport());
}
