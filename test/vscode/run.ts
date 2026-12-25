// Starts VS Code with this extension and a fake Copilot, and runs suite.ts inside it. Several windows share the tests.
import { createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { downloadAndUnzipVSCode, runTests } from '@vscode/test-electron';

const root = join(import.meta.dirname, '..', '..');
// More windows don't help, because most of the time goes into starting Git.
const windows = Math.min(4, Math.ceil(availableParallelism() / 4));
// Without a path, this downloads a copy of VS Code into .vscode-test.
const vscodeExecutablePath = process.env.VSCODE_PATH ?? (await downloadAndUnzipVSCode());

await Promise.all(Array.from({ length: windows }, (_, window) => runWindow(window)));

async function runWindow(window: number): Promise<void> {
  const folder = join(root, '.vscode-test', `window-${window}`);
  const reportFile = join(folder, 'report.txt');
  const logFile = join(folder, 'vscode.log');
  mkdirSync(folder, { recursive: true });
  // What the extension remembers belongs to the run before.
  rmSync(join(folder, 'user-data', 'User', 'globalStorage'), { recursive: true, force: true });
  writeFileSync(reportFile, '');
  const log = createWriteStream(logFile);
  let problem = '';
  try {
    await runTests({
      extensionDevelopmentPath: [root, join(root, 'test', 'vscode', 'fake-copilot')],
      extensionTestsPath: join(root, 'dist', 'test', 'vscode', 'suite.js'),
      extensionTestsEnv: { REPORT_FILE: reportFile, WINDOW: `${window}`, WINDOWS: `${windows}` },
      launchArgs: [
        `--user-data-dir=${join(folder, 'user-data')}`,
        // The fake can only take Copilot's place while the real one is off.
        ...['--disable-extension', 'GitHub.copilot-chat'],
      ],
      vscodeExecutablePath,
      // VS Code writes a lot about itself, which would bury the results.
      stdout: log,
      stderr: log,
    });
  } catch (error) {
    process.exitCode = 1;
    problem = `${error}\nWhat VS Code wrote is in ${logFile}\n`;
  }
  console.log((readFileSync(reportFile, 'utf8') || 'VS Code didn’t get as far as running the tests.\n') + problem);
}
