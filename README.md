# copilot-pr-review
VS Code extension for the whole pull request lifecycle: open, review, update and merge with help from GitHub Copilot, and keep the docs on GitHub Pages up to date.

**So far, it reviews pull requests.** Copilot looks for problems, and you decide what gets posted. The planned docs website depends on a question that still needs a test: [does GitHub Pages publish while GitHub Actions is off?](pages-test/README.md)

## Install it

1. With Node.js 24.5 or later, run `npm install` and then `npm run package`.
2. In the Extensions view of VS Code, open the **…** menu, choose **Install from VSIX…** and pick `copilot-pr-review-0.2.0.vsix`.
3. Sign in to Copilot in VS Code. Every review uses some of your Copilot allowance.
4. If your pull requests aren’t on github.com, add your GitHub address to the setting `github-enterprise.uris`, such as `https://octocat.ghe.com`. Before VS Code had that setting, it was `github-enterprise.uri`.

If VS Code won’t install the file, or disables the extension because it isn’t in the allowed list, an administrator has to add `reecemiao.copilot-pr-review` to that list.

## Review a pull request

1. Click the **Copilot PR Review** icon in the activity bar, and sign in to GitHub. The list shows the pull requests that are waiting for your review, and your own.
2. Click one of them. For any other, run **Copilot PR Review: Review a Pull Request** from the Command Palette, and paste its URL. The branch doesn’t have to be checked out.
3. Pick a Copilot model. The first time, VS Code asks whether the extension may use Copilot.
4. A tab opens with the findings. Tick the ones that you want to post, and edit their wording if you like. The text below the code is what gets posted. The bold line above the code is only a title for you.
5. Choose **Comment**, **Approve** or **Request changes**, and click **Post review**. On GitHub, it is one normal review under your name.

Good to know:

- Copilot can get line numbers wrong, so the extension looks up the code that Copilot quotes. When that code isn’t in the changes, the finding says so. GitHub can’t attach a comment to it then, but you can add it to the overall comment.
- Copilot sees the changes and a few lines around them, and nothing else of the repository. In a very large pull request, the longest changes are left out. The tab tells you which files Copilot didn’t see.
- The review belongs to the commit that Copilot saw. Commits that are pushed later aren’t part of it.
- Closing the tab or VS Code discards everything that you haven’t posted.

The extension sends the title, the description and the changes of the pull request to Copilot. It writes to GitHub only when you click **Post review**. Its sign-in would allow more, because GitHub has no narrower permission for private repositories.

## When something goes wrong

| Message | What to do |
|---|---|
| Copilot offers no models here. | Sign in to Copilot, or ask an administrator about your license and the Copilot policies. |
| This extension isn’t allowed to use Copilot. | Somebody chose **Cancel** when VS Code asked. Start the review again, and choose **Allow**. |
| Copilot didn’t answer: … | Copilot turned the request down. The rest of the message is its reason, such as a used-up allowance. |
| Copilot’s answer can’t be read. | Try again, or pick another model. The Output panel shows the answer under **Copilot PR Review**. |
| GitHub can’t find this pull request, or your account can’t see it. | If you use several GitHub accounts, run **Manage Extension Account Preferences** from the Command Palette, and pick the right one. |
| GitHub answered 422: … | GitHub turned the review down, and the rest of the message says why. Nothing was posted, and everything you wrote is still in the tab. |

## Working on the code

Press F5 in VS Code to run the extension from the source code. VS Code then ignores a company’s list of allowed extensions, so try the packaged one as well.

- `src` is the extension, and `webview` is the page inside the review tab. The page has no access to VS Code or GitHub. It only exchanges the messages in `src/messages.ts` with the extension.
- `npm run test:unit` tests the parts that don’t need VS Code.
- `npm run test:vscode` tests the extension inside VS Code. GitHub and Copilot are fake, so it posts nothing and uses nobody’s allowance. It downloads a copy of VS Code first. To use an installed one, put the path of its executable in `VSCODE_PATH`.
- `npm test` does both.
