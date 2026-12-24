// Starts VS Code with this extension and a fake Copilot, and runs suite.ts inside it.
import { createWriteStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTests } from '@vscode/test-electron';

const root = join(import.meta.dirname, '..', '..');
const reportFile = join(root, '.vscode-test', 'report.txt');
const logFile = join(root, '.vscode-test', 'vscode.log');
mkdirSync(join(root, '.vscode-test'), { recursive: true });
writeFileSync(reportFile, '');
const log = createWriteStream(logFile);

try {
  await runTests({
    extensionDevelopmentPath: [root, join(root, 'test', 'vscode', 'fake-copilot')],
    extensionTestsPath: join(root, 'dist', 'test', 'vscode', 'suite.js'),
    extensionTestsEnv: { REPORT_FILE: reportFile },
    // The fake can only take Copilot's place while the real one is off.
    launchArgs: ['--disable-extension', 'GitHub.copilot-chat'],
    // Without a path, this downloads a copy of VS Code into .vscode-test.
    vscodeExecutablePath: process.env.VSCODE_PATH,
    // VS Code writes a lot about itself, which would bury the results.
    stdout: log,
    stderr: log,
  });
} catch (error) {
  process.exitCode = 1;
  console.error(`${error}\nWhat VS Code wrote is in ${logFile}`);
}
console.log(readFileSync(reportFile, 'utf8') || 'VS Code didn’t get as far as running the tests.');
