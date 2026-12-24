/**
 * Signs in to the portal of a config file and shows what the app would get from it.
 *
 * Usage: node tools/check-portal.ts <config>, e.g. cptc for config/cptc.json
 */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

import { loadConfig, normalizeTeamName } from "../src/lib/config.ts";
import { isUserFacing } from "../src/lib/errors.ts";
import { fetchPortal } from "../src/lib/portal.ts";

const SCREENSHOT = "portal-check.png";

async function main(profile: string | undefined): Promise<void> {
  if (!profile) throw new Error("Usage: node tools/check-portal.ts <config>, e.g. cptc");
  const config = loadConfig(profile);
  console.log(`Signing in to ${config.portal.url}. Nothing is stored.`);
  const [username, password] = await ask(["Username: ", "Password: "]);

  const { teamNames, feedback } = await fetchPortal(
    config.portal,
    { username, password },
    {
      onFailure: async (page) => {
        await page.screenshot({ path: SCREENSHOT });
        console.error(`Stopped at ${page.url().split("?")[0]}, see ${SCREENSHOT}`);
      },
    },
  );
  const roster = new Set(config.teams.map(normalizeTeamName));
  for (const name of teamNames) {
    const isListed = roster.has(normalizeTeamName(name));
    console.log(`Team:     ${name}${isListed ? "" : ` (not in config/${profile}.json)`}`);
  }
  for (const { stage, data } of feedback) {
    console.log(`Feedback: ${stage}, ${Math.round(data.length / 1024)} KB`);
  }
  if (feedback.length === 0) console.log("Feedback: none, so teams upload it themselves");
}

/** Asks one question after another without showing the last answer, which is the password. */
async function ask(questions: string[]): Promise<string[]> {
  let isHidden = false;
  const output = new Writable({
    write: (chunk, _encoding, done) => {
      if (!isHidden) process.stdout.write(chunk);
      done();
    },
  });
  const terminal = createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });
  const lines = terminal[Symbol.asyncIterator]();
  const answers: string[] = [];
  for (const [index, question] of questions.entries()) {
    process.stdout.write(question);
    isHidden = index === questions.length - 1;
    const line = await lines.next();
    if (line.done) throw new Error("\nCancelled.");
    answers.push(line.value);
  }
  process.stdout.write("\n");
  terminal.close();
  return answers;
}

main(process.argv[2]).catch((error: unknown) => {
  const isExpected = isUserFacing(error) || error instanceof Error;
  console.error(isExpected ? error.message : error);
  process.exitCode = 1;
});
