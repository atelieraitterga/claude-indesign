import { execFile } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { buildScript } from "./prelude.js";

const execFileAsync = promisify(execFile);

// InDesign wird über die Bundle-ID angesprochen, nie über den Anwendungsnamen:
// ein falscher Name ist ein Kompilierfehler (-2740), keine saubere Fehlermeldung.
const BUNDLE_ID = "com.adobe.InDesign";

// Der AppleEvent-Timeout liegt sonst bei 120 s (-1712). Lange Skripte
// brauchen mehr.
const APPLE_EVENT_TIMEOUT_S = 600;

/** AppleScript-Stringliteral: nur ASCII, Anführungszeichen und Backslash escaped. */
function asLiteral(value) {
  const ascii = String(value).replace(/[^\x20-\x7e]/g, "?");
  return `"${ascii.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Führt ExtendScript im laufenden InDesign aus.
 *
 * Der Code geht als UTF-8-.jsx-Tempdatei rüber, nicht als Inline-String —
 * das erledigt Quoting und Encoding in einem Zug.
 *
 * @param {string} code       Funktionskörper; sein `return` wird zum Ergebnis.
 * @param {object} [options]
 * @param {string} [options.undoName]  Name des Undo-Schritts (ein ⌘Z = ein Aufruf).
 * @param {string|null} [options.document] Zieldokument. Fehlt es, wirft `doc()`.
 * @param {boolean} [options.workingCopy] true schreibt in `<name>--claude.indd`
 *   statt in das genannte Dokument.
 * @param {number} [options.timeoutMs] Abbruch clientseitig; InDesign läuft weiter.
 * @returns {Promise<{ok: true, result: unknown, document?: string, copiedFrom?: string}
 *   | {ok: false, error: object}>}
 */
export async function runJsx(code, options = {}) {
  const {
    undoName = "Claude Code",
    document = null,
    workingCopy = false,
    timeoutMs = (APPLE_EVENT_TIMEOUT_S + 30) * 1000,
  } = options;

  const dir = await mkdtemp(join(tmpdir(), "indesign-mcp-"));
  const scriptPath = join(dir, "payload.jsx");

  try {
    const { script, lineOffset } = buildScript(code, document, workingCopy);
    await writeFile(scriptPath, script, "utf8");

    const applescript = [
      `with timeout of ${APPLE_EVENT_TIMEOUT_S} seconds`,
      `  tell application id ${asLiteral(BUNDLE_ID)}`,
      `    do script (POSIX file ${asLiteral(scriptPath)}) language javascript ` +
        `undo mode entire script undo name ${asLiteral(undoName)}`,
      `  end tell`,
      `end timeout`,
    ].join("\n");

    let stdout;
    try {
      ({ stdout } = await execFileAsync("osascript", ["-e", applescript], {
        timeout: timeoutMs,
        maxBuffer: 128 * 1024 * 1024, // der Rückkanal trägt belegt 64 MB
      }));
    } catch (err) {
      // Ein clientseitiger Abbruch stoppt das Skript in InDesign *nicht* —
      // die App bleibt bis zu dessen natürlichem Ende taub. Das gehört in die
      // Fehlermeldung, sonst sucht man den Hänger an der falschen Stelle.
      if (err.killed) {
        return {
          ok: false,
          error: {
            name: "TimeoutError",
            message:
              `No result after ${Math.round(timeoutMs / 1000)} s. ` +
              `The script keeps running in InDesign, and the app stays unresponsive until it finishes.`,
          },
        };
      }
      return {
        ok: false,
        error: {
          name: "AppleScriptError",
          // Lokalisierter Text — nie parsen, nur weiterreichen.
          message: String(err.stderr || err.message).trim(),
        },
      };
    }

    const raw = stdout.trim();
    try {
      const parsed = JSON.parse(raw);
      if (!parsed.ok && typeof parsed.error?.line === "number") {
        // Wirft das Prelude selbst (etwa doc() ohne offenes Dokument), gibt es
        // keine Zeile im Aufrufer-Code — dann lieber keine als eine falsche.
        if (parsed.error.line > lineOffset) parsed.error.line -= lineOffset;
        else delete parsed.error.line;
        delete parsed.error.fileName; // eine Tempdatei hilft dem Aufrufer nicht
      }
      return parsed;
    } catch {
      return {
        ok: false,
        error: {
          name: "ProtocolError",
          message: "Result was not JSON; the prelude was bypassed.",
          raw: raw.slice(0, 2000),
        },
      };
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
