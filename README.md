# copilot-pr-review
VS Code extension for the whole pull request lifecycle: open, review, update and merge with help from GitHub Copilot, and keep the docs on GitHub Pages up to date.

**So far, it opens and reviews pull requests.** Copilot writes the first version of the text and looks for problems, and you decide what gets posted. The planned docs website depends on a question that still needs a test: [does GitHub Pages publish while GitHub Actions is off?](pages-test/README.md)

## Install it

1. With Node.js 24.5 or later, run `npm install` and then `npm run package`.
2. In the Extensions view of VS Code, open the **…** menu, choose **Install from VSIX…** and pick `copilot-pr-review-0.3.0.vsix`.
3. Sign in to Copilot in VS Code. Everything that Copilot writes for you uses some of your allowance.
4. If your pull requests aren’t on github.com, add your GitHub address to the setting `github-enterprise.uris`, such as `https://octocat.ghe.com`. Before VS Code had that setting, it was `github-enterprise.uri`.

If VS Code won’t install the file, or disables the extension because it isn’t in the allowed list, an administrator has to add `reecemiao.copilot-pr-review` to that list.

## Open a pull request

1. Commit your changes on a branch of their own.
2. Click the **Copilot PR Review** icon in the activity bar, and then the **Open a Pull Request** button above the list. You can also run **Copilot PR Review: Open a Pull Request** from the Command Palette.
3. A tab opens with your commits. Click **Write with Copilot** to get a title and a description, and edit both. If the repository has a template for descriptions, Copilot follows it.
4. Choose the branch that the changes go into, the reviewers, and whether it is a draft.
5. Click **Open pull request**. This pushes your branch and opens the pull request under your name.

Good to know:

- Nothing is pushed before you click **Open pull request**. The branch is only ever pushed under its own name.
- Changes that you haven’t committed aren’t part of the pull request. The tab tells you when there are some.
- From a fork, the pull request goes to the original repository, unless you choose another branch.
- Copilot sees your commit messages and the changes. In a very large branch, the longest changes are left out.
- It works without Copilot, too. Then you write the text yourself.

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

## What it sends and where

- **To Copilot:** when you start a review, the title, the description and the changes of that pull request. When you click **Write with Copilot**, your commit messages, the changes and the template.
- **To GitHub:** only what you post with **Post review** or **Open pull request**. The sign-in would allow more, because GitHub has no narrower permission for private repositories.

## When something goes wrong

| Message | What to do |
|---|---|
| Copilot offers no models here. | Sign in to Copilot, or ask an administrator about your license and the Copilot policies. |
| This extension isn’t allowed to use Copilot. | Somebody chose **Cancel** when VS Code asked. Try again, and choose **Allow**. |
| Copilot didn’t answer: … | Copilot turned the request down. The rest of the message is its reason, such as a used-up allowance. |
| Copilot’s answer can’t be read. | Try again, or pick another model. The Output panel shows the answer under **Copilot PR Review**. |
| GitHub can’t find …, or your account can’t see it. | If you use several GitHub accounts, run **Manage Extension Account Preferences** from the Command Palette, and pick the right one. |
| GitHub answered 422: … | GitHub turned down what you wanted to post, and the rest of the message says why. Everything you wrote is still in the tab. |
| Git can’t push … | The rest of the message is Git’s reason. Often, somebody else pushed to the same branch, and you have to pull first. |
| … wasn’t pushed, so there is no pull request yet. | Git refused, and VS Code showed the reason in a message of its own. Solve that first, and click **Open pull request** again. |

## Working on the code

Press F5 in VS Code to run the extension from the source code. VS Code then ignores a company’s list of allowed extensions, so try the packaged one as well.

- `src` is the extension, and `webview` has the pages inside its tabs. A page has no access to VS Code, Git or GitHub. It only exchanges the messages in `src/messages.ts` with the extension.
- `npm run test:unit` tests the parts that don’t need VS Code.
- `npm run test:vscode` tests the extension inside VS Code, in three windows at once. GitHub and Copilot are fake, so it posts nothing and uses nobody’s allowance. Git is real, but works only in a temporary folder. It downloads a copy of VS Code first. To use an installed one, put the path of its executable in `VSCODE_PATH`.
- `npm test` does both.
