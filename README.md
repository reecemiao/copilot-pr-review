# copilot-pr-review
VS Code extension for the whole pull request lifecycle: open, review, update and merge with help from GitHub Copilot, and keep the docs on GitHub Pages up to date.

**For now, it is only a test.** Everything planned depends on two questions, so the first step answers those:

1. [Can our own extension use Copilot?](#can-our-own-extension-use-copilot) The reviews need this.
2. [Does GitHub Pages publish while GitHub Actions is off?](pages-test/README.md) The docs website needs this.

## Can our own extension use Copilot?

Install the packaged extension for this test. Running it from the source code isn’t a fair one, because VS Code then ignores a company’s list of allowed extensions.

1. With Node.js 24.5 or later, run `npm install` and then `npm run package`.
2. In the Extensions view of VS Code, open the **…** menu, choose **Install from VSIX…** and pick `copilot-pr-review-0.1.0.vsix`.
3. Sign in to Copilot in VS Code, with the account whose license you want to test.
4. If your pull requests aren’t on github.com, add your GitHub address to the setting `github-enterprise.uris`, such as `https://octocat.ghe.com`. Before VS Code had that setting, it was `github-enterprise.uri`.
5. Run **Copilot PR Review: Ask Copilot About a Pull Request** from the Command Palette, and paste the URL of a pull request.
6. VS Code asks whether the extension may sign in to GitHub, and whether it may use Copilot. Allow both.

The Output panel shows the answer, and the result below it:

| Result | Can it use Copilot? |
|---|---|
| Copilot answered this extension. | Yes, if the answer really is about your pull request. |
| Copilot offers no models here. | Not like this. Sign in to Copilot, or ask an administrator about your license and the Copilot policies. |
| Copilot didn’t answer: … | Copilot turned the request down. The rest of the line is its reason, such as a used-up allowance. |
| This extension isn’t allowed to use Copilot. | Not decided yet. Somebody chose **Cancel** when VS Code asked, so run the command again. |
| Something about GitHub | Not decided yet. The pull request couldn’t be read, and the message says why. If GitHub can’t find it and you use several GitHub accounts, run **Manage Extension Account Preferences** from the Command Palette and pick the right one. |

If VS Code won’t install the file, or disables the extension because it isn’t in the allowed list, an administrator has to add `reecemiao.copilot-pr-review` to that list.

The extension reads the title, the description and the changes of the pull request, and sends them to Copilot. It writes nothing to GitHub. Its sign-in would allow that, because GitHub has no narrower permission for reading private repositories.

## Working on the code

Press F5 in VS Code to run the extension from the source code.

- `npm run test:unit` tests the parts that don’t need VS Code.
- `npm run test:vscode` tests the command inside VS Code, with a fake GitHub and a fake Copilot, so it uses nobody’s allowance. It downloads a copy of VS Code first. To use an installed one, put the path of its executable in `VSCODE_PATH`.
- `npm test` does both.
