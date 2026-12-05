/*
 * Stop early, with a clear message, on a Node version this project doesn't support.
 *
 * Runs before `npm install` (root and web/) and before the dev/start scripts. On an old Node the tools fail
 * much later with cryptic errors (e.g. "node:util does not provide an export named 'styleText'").
 *
 * Why not `engine-strict=true` in .npmrc: that also enforces every dependency's own "engines" field, and
 * several (concurrently, chalk, Babel 8, chokidar) declare Node 22+ even though they run fine on 20.19, so it
 * would refuse supported installs. This checks only our requirement, read from package.json "engines".
 *
 * Deliberately old-style JavaScript (var, no optional chaining) so it runs on any Node old enough to need it.
 */
var fs = require("fs");
var path = require("path");

var pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
var range = (pkg.engines && pkg.engines.node) || "";
var min = /(\d+)\.(\d+)/.exec(range);
if (!min) process.exit(0);

var need = [Number(min[1]), Number(min[2])];
var have = process.versions.node.split(".").map(Number);

if (have[0] < need[0] || (have[0] === need[0] && have[1] < need[1])) {
  console.error(
    "\n  Foresight needs Node " + need[0] + "." + need[1] + " or newer, but this terminal is running Node " + process.version + ".\n" +
      "  With nvm:  nvm install && nvm use   (reads .nvmrc), then run the command again.\n"
  );
  process.exit(1);
}
