#!/usr/bin/env node
import { main } from "../src/server.js";

main().catch((err) => {
  // stdout gehört dem Protokoll — Fehler ausschließlich nach stderr.
  console.error(err);
  process.exit(1);
});
