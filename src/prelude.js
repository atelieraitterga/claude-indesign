// Das ES3-Fundament, das der Server jedem Nutzskript voranstellt.
//
// ExtendScript in InDesign ist ES3: kein JSON, kein Object.keys, kein forEach,
// kein Array.isArray, kein trim. Und AppleScript coerct jeden Rückgabewert,
// der kein String ist (Array -> "1, 2, 3", Objekt -> ""). Deshalb gilt hier
// überall: eine einzige Zeichenkette geht zurück, und die ist JSON.

/**
 * ExtendScript-Stringliteral. Alles außerhalb von druckbarem ASCII wird
 * escaped: ob InDesign die .jsx-Datei als UTF-8 liest, ist nicht verlässlich —
 * ein Dokumentname mit Umlaut käme sonst als Datenmüll an.
 */
function jsxString(value) {
  let out = '"';
  const s = String(value);
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    const n = s.charCodeAt(i);
    if (c === '"') out += '\\"';
    else if (c === "\\") out += "\\\\";
    else if (n < 32 || n > 126) out += "\\u" + n.toString(16).padStart(4, "0");
    else out += c;
  }
  return out + '"';
}

/**
 * Baut das vollständige .jsx-Skript: Prelude + Nutzcode im try/catch.
 * Der Nutzcode ist ein Funktionskörper — sein `return` wird zum Ergebnis.
 *
 * @param {string} userCode
 * @param {string|null} [documentName]  Zieldokument. Fehlt es, wirft `doc()` —
 *   nur zielfreie Aufrufe wie `status` kommen ohne aus.
 * @param {boolean} [workingCopy]  true leitet in eine Arbeitskopie um,
 *   false schreibt in das genannte Dokument selbst.
 */
export function buildScript(userCode, documentName = null, workingCopy = false) {
  const header = `${PRELUDE}

var __idResult;
try {
  __idInteraction.suppress();
  ${documentName === null ? "" : `__idDoc.checkout(${jsxString(documentName)}, ${workingCopy === true});`}
  __idUnits.pin();
  __idResult = __idOk((function () {
`;
  const script = `${header}${userCode}
  })());
} catch (e) {
  __idResult = __idErr(e);
} finally {
  __idUnits.unpin();
  __idInteraction.restore();
}
__idResult;
`;
  // InDesign zählt Fehlerzeilen über die ganze Datei. Der Aufrufer kennt nur
  // seinen eigenen Code — also verrechnen wir den Prelude-Vorbau wieder heraus.
  return { script, lineOffset: header.split("\n").length - 1 };
}

const PRELUDE = String.raw`
// ---- JSON-Serialisierer (ES3) ---------------------------------------------
function __idQuote(s) {
  var out = '"';
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    var n = s.charCodeAt(i);
    if (c === '"') out += '\\"';
    else if (c === "\\") out += "\\\\";
    else if (n < 32 || n > 126) {
      // Alles außerhalb von druckbarem ASCII wird escaped. Der Rückkanal über
      // AppleScript ist nur für ASCII verlässlich — Umlaute und Emoji kämen
      // sonst als Datenmüll an.
      var h = n.toString(16);
      while (h.length < 4) h = "0" + h;
      out += "\\u" + h;
    } else out += c;
  }
  return out + '"';
}

function __idSerialize(v, depth) {
  if (depth > 8) return __idQuote("[nested too deeply]");
  if (v === null || v === undefined) return "null";
  var t = typeof v;
  if (t === "string") return __idQuote(v);
  if (t === "boolean") return v ? "true" : "false";
  if (t === "number") return isFinite(v) ? String(v) : "null";
  if (t === "function") return __idQuote("[function]");
  if (v instanceof Array) {
    var parts = [];
    for (var i = 0; i < v.length; i++) parts[parts.length] = __idSerialize(v[i], depth + 1);
    return "[" + parts.join(",") + "]";
  }
  if (v instanceof Date) return __idQuote(v.toString());
  // Plain Object? Nur eigene, aufzählbare Schlüssel. InDesign-Objekte (Document,
  // Rectangle …) haben Hunderte Properties, von denen manche beim Lesen werfen —
  // die serialisieren wir bewusst nicht, sondern nennen nur ihren Typ.
  if (v.constructor === Object) {
    var keys = [];
    for (var k in v) if (v.hasOwnProperty(k)) keys[keys.length] = k;
    var pairs = [];
    for (var j = 0; j < keys.length; j++) {
      pairs[pairs.length] = __idQuote(keys[j]) + ":" + __idSerialize(v[keys[j]], depth + 1);
    }
    return "{" + pairs.join(",") + "}";
  }
  return __idQuote(String(v));
}

function __idOk(value) {
  // Keine Automatik bleibt still: jede Antwort nennt das Dokument, in dem
  // gearbeitet wurde, und ob es dafür erst angelegt werden musste.
  var meta = "";
  if (__idDoc.name() !== null) {
    meta += ',"document":' + __idQuote(__idDoc.name());
    if (__idDoc.copiedFrom() !== null) meta += ',"copiedFrom":' + __idQuote(__idDoc.copiedFrom());
  }
  return '{"ok":true,"result":' + __idSerialize(value, 0) + meta + "}";
}

function __idErr(e) {
  var o = {
    name: e && e.name ? String(e.name) : "Error",
    message: e && e.message ? String(e.message) : String(e),
  };
  // InDesign hängt Fehlernummer und Zeile an; beides ist optional.
  if (e && e.number !== undefined) o.number = Number(e.number);
  if (e && e.line !== undefined) o.line = Number(e.line);
  if (e && e.fileName) o.fileName = String(e.fileName);
  return '{"ok":false,"error":' + __idSerialize(o, 0) + "}";
}

// ---- Maßeinheiten ----------------------------------------------------------
// Der Agent denkt in Millimetern, InDesign rechnet intern in Punkt.
function mm(v) { return v * 2.834645669291339; }
function pt(v) { return v; }
function toMm(v) { return v / 2.834645669291339; }

// Rechteck-Geometrie in InDesign-Reihenfolge: [y1, x1, y2, x2], alles in mm.
function mmBounds(x, y, w, h) { return [mm(y), mm(x), mm(y + h), mm(x + w)]; }

// ---- Maßeinheiten festnageln ----------------------------------------------
// InDesign liefert und erwartet Zahlen in den *Linealeinheiten* des Dokuments.
// Stünde das Lineal auf Pica, wäre jedes mm() daneben. Für die Dauer des
// Skripts gilt Punkt; danach bekommt der Designer sein Lineal zurück.
var __idUnits = (function () {
  var h = null, v = null, d = null;
  // Das Lineal gehoert dem Dokument, in dem gearbeitet wird — nicht dem, das
  // gerade vorn liegt. Und es geht genau diesem Dokument wieder zurueck.
  function ruled() {
    if (d !== null) return d;
    if (__idDoc.name() !== null) d = __idDoc.get();
    else if (app.documents.length > 0) d = app.activeDocument;
    return d;
  }
  return {
    pin: function () {
      try {
        h = app.scriptPreferences.measurementUnit;
        app.scriptPreferences.measurementUnit = MeasurementUnits.POINTS;
      } catch (e) {}
      try {
        if (ruled() !== null) {
          var u = ruled().viewPreferences;
          v = [u.horizontalMeasurementUnits, u.verticalMeasurementUnits];
          u.horizontalMeasurementUnits = MeasurementUnits.POINTS;
          u.verticalMeasurementUnits = MeasurementUnits.POINTS;
        }
      } catch (e) {}
    },
    unpin: function () {
      try {
        if (v !== null) {
          var u = ruled().viewPreferences;
          u.horizontalMeasurementUnits = v[0];
          u.verticalMeasurementUnits = v[1];
        }
      } catch (e) {}
      try {
        if (h !== null) app.scriptPreferences.measurementUnit = h;
      } catch (e) {}
    },
  };
})();

// ---- Interaktion -----------------------------------------------------------
// Ein Modaldialog ohne Nutzer davor blockiert die Bridge auf unbestimmte Zeit.
var __idInteraction = (function () {
  var saved = null;
  return {
    suppress: function () {
      try {
        saved = app.scriptPreferences.userInteractionLevel;
        app.scriptPreferences.userInteractionLevel = UserInteractionLevels.NEVER_INTERACT;
      } catch (e) {}
    },
    restore: function () {
      try {
        if (saved !== null) app.scriptPreferences.userInteractionLevel = saved;
      } catch (e) {}
    },
  };
})();

// ---- Dokument -------------------------------------------------------------
// Geschrieben wird in das Dokument, das beim Namen genannt wurde. Der Schutz
// der Handarbeit liegt im Undo-Stack: ein Aufruf ist ein benannter Schritt,
// ein ⌘Z nimmt ihn ganz zurueck.
//
// Wer die Arbeitskopie will, setzt workingCopy — dann wird ein genanntes
// Original nach "<name>--claude.indd" umgeleitet.
//
// Das Ziel wird immer beim Namen genannt — app.activeDocument gibt es hier
// nicht. Der Designer darf blättern, wechseln, ein zweites Dokument öffnen.

var __ID_SUFFIX = "--claude";

/** Alle offenen Dokumente mit genau diesem Namen. */
function __idByName(name) {
  var hits = [];
  for (var i = 0; i < app.documents.length; i++) {
    if (app.documents[i].name === name) hits[hits.length] = app.documents[i];
  }
  return hits;
}

/** Vollständiger Pfad, oder null bei einem nie gespeicherten Dokument. */
function __idPath(d) {
  try {
    return d.saved ? d.fullName.fsName : null;
  } catch (e) {
    return null;
  }
}

/** "…/layout.indd" -> "…/layout--claude.indd" */
function __idCopyPath(fsName) {
  var dot = fsName.lastIndexOf(".");
  var slash = fsName.lastIndexOf("/");
  if (dot > slash) return fsName.substring(0, dot) + __ID_SUFFIX + fsName.substring(dot);
  return fsName + __ID_SUFFIX;
}

function __idIsWorkingCopy(name) {
  var dot = name.lastIndexOf(".");
  var base = dot > 0 ? name.substring(0, dot) : name;
  return base.length >= __ID_SUFFIX.length &&
    base.substring(base.length - __ID_SUFFIX.length) === __ID_SUFFIX;
}

var __idDoc = (function () {
  var target = null, copiedFrom = null;

  /** Genau ein offenes Dokument dieses Namens, sonst ein klarer Fehler. */
  function resolve(name) {
    var hits = __idByName(name);
    if (hits.length === 0) {
      throw new Error(
        "Document '" + name + "' is not open. The bridge does not open originals: " +
        "open it by hand, or call 'status' to list open documents."
      );
    }
    if (hits.length > 1) {
      // Raten hiesse hier: ins falsche Dokument schreiben.
      var paths = [];
      for (var i = 0; i < hits.length; i++) paths[paths.length] = __idPath(hits[i]) || "(unsaved)";
      throw new Error(
        "Several open documents are named '" + name + "': " + paths.join(" | ") +
        ". Close one of them."
      );
    }
    return hits[0];
  }

  return {
    checkout: function (name, workingCopy) {
      var d = resolve(name);

      if (!workingCopy || __idIsWorkingCopy(d.name)) {
        target = d;
        copiedFrom = null;
        return d;
      }

      var original = __idPath(d);
      if (original === null) {
        throw new Error(
          "'" + name + "' has never been saved, so there is no place for the working copy. " +
          "Save it once, then try again."
        );
      }

      var copy = new File(__idCopyPath(original));
      var copyName = copy.name;
      var open = __idByName(copyName);

      if (open.length > 1) {
        throw new Error("Several open documents are named '" + copyName + "'. Close one of them.");
      }
      if (open.length === 1) {
        // Die Kopie ist schon offen und traegt den letzten Stand. Weiterarbeiten.
        target = open[0];
      } else {
        // Vorhandene Kopie wird nie ueberschrieben — nur angelegt, wenn sie fehlt.
        // saveACopy schreibt den aktuellen Bearbeitungsstand; das Original
        // bleibt ungespeichert und unangetastet.
        if (!copy.exists) d.saveACopy(copy);
        target = app.open(copy);
      }
      copiedFrom = name;
      return target;
    },
    get: function () {
      if (target === null) {
        throw new Error("No target document given. run_jsx needs 'document'.");
      }
      return target;
    },
    name: function () { return target === null ? null : target.name; },
    copiedFrom: function () { return copiedFrom; },
  };
})();

/** Das Zieldokument — das genannte, oder dessen Arbeitskopie. */
function doc() {
  return __idDoc.get();
}
`;
