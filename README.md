# copilot-pr-review
VS Code extension for the whole pull request lifecycle: open, review, update and merge with help from GitHub Copilot, and keep the docs on GitHub Pages up to date.

**It opens, reviews, updates and merges pull requests, compares them with the docs, writes the first docs and what’s new, and turns docs into a website.** Copilot writes the first version and looks for problems, and you decide what gets posted, committed, merged or published. The website should work without GitHub Actions, but that still needs a test on your GitHub: [does GitHub Pages publish while GitHub Actions is off?](pages-test/README.md)

## Install it

1. With Node.js 24.5 or later, run `npm install` and then `npm run package`.
2. In the Extensions view of VS Code, open the **…** menu, choose **Install from VSIX…** and pick `copilot-pr-review-0.8.0.vsix`.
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
2. Click one that is waiting for your review. For any other, run **Copilot PR Review: Review a Pull Request** from the Command Palette, and paste its URL. The branch doesn’t have to be checked out.
3. Pick a Copilot model. The first time, VS Code asks whether the extension may use Copilot.
4. A tab opens with the findings. Tick the ones that you want to post, and edit their wording if you like. The text below the code is what gets posted. The bold line above the code is only a title for you.
5. Choose **Comment**, **Approve** or **Request changes**, and click **Post review**. On GitHub, it is one normal review under your name. Before you approve, the tab tells you when checks are failing or comments are still open.

If the pull request changes ten files or more, a guide stands above the findings: what changes, in which order to read the files, and what is risky about them. A click on a file opens its changes.

When Copilot reports something that your team never wants to hear about:

1. Click **Don’t flag this again** next to the finding. Copilot proposes a rule, and you can put it into your own words.
2. Click **Save as a team rule**. This opens a pull request that adds the rule to `.github/review-rules.md`. While it is open, further rules go there, too.
3. As soon as that is merged, the rule counts in everybody’s reviews of the repository. You can also change the file by hand, and write down what Copilot should look for.

When you review the same pull request again:

- You choose whether Copilot looks only at what is new since your last review, or at everything again.
- Points that somebody has raised already, or that you decided not to post, don’t come up a second time.
- The tab lists the comments that are still open, and says which ones look fixed. **Resolve** closes one of them on GitHub.

Good to know:

- Copilot can get line numbers wrong, so the extension looks up the code that Copilot quotes. When that code isn’t in the changes, the finding says so. GitHub can’t attach a comment to it then, but you can add it to the overall comment.
- Copilot sees the changes and a few lines around them. It can look up the rest in the whole repository, such as where a changed function is used. If a finding depends on code that the pull request doesn’t touch, the tab shows that code, too.
- In a very large pull request, the longest changes are left out. The tab tells you which files Copilot didn’t see.
- The review belongs to the commit that Copilot saw. Commits that are pushed later aren’t part of it.
- What is new also counts after a rebase. What only came in from the main branch doesn’t.
- The extension remembers on your computer which points you didn’t post. On another computer, Copilot can bring them up again.
- Closing the tab or VS Code discards everything that you haven’t posted.

## Answer the comments on your pull request

1. Click one of your own pull requests in the list. A tab shows the comments that wait for your answer. To let Copilot review your own changes instead, right-click the pull request and choose **Review a Pull Request**.
2. Click **Draft fixes and replies**, and pick a Copilot model. For each comment, you get a reply, and a fix if the code should change. You can edit both, or write the replies without Copilot.
3. Tick the fixes and the replies that you want to use, one by one.
4. Click **Commit and reply**. The fixes become one commit on the branch of the pull request, and then the replies are sent.

Good to know:

- Nobody has run the fixes before you commit them. Pull the branch and test it.
- Copilot sees the comments and the changed files, but no other files of the repository. It can’t add new files.
- The reviewers decide when a comment is done, so a reply doesn’t resolve it.

## Merge a pull request

1. Click **Merge…** in the tab of a review or of your comments. You can also point at a pull request in the list and click the merge button next to it.
2. If the repository allows several ways to merge, choose one.
3. VS Code lists the open problems: failing or running checks, open comments, commits that you haven’t reviewed, conflicts, or a missing approval. Confirm if you want to merge anyway.

GitHub’s own rules still apply. If the repository requires an approval, for example, GitHub turns the merge down without one.

## Check the docs of a pull request

1. In the list, point at a pull request and click the book next to it. For any other, run **Copilot PR Review: Check the Docs of a Pull Request** from the Command Palette, and paste its URL.
2. Pick a Copilot model. A tab opens with edits for the pages that the pull request makes wrong or incomplete, and sometimes with a new page.
3. Tick the edits that you want to use. **Edit text** lets you change their wording.
4. Click **Commit to the pull request**. If the author should decide, click **Send as a comment** instead.

Good to know:

- The docs are the README at the top of the repository and the pages in its `docs` folder: Markdown, reStructuredText or AsciiDoc.
- The commit goes to the branch of the pull request, so you have to be allowed to push there. For a fork, its owner has to allow edits by maintainers.
- In a very large `docs` folder, Copilot sees the pages that have the most to do with the changes. The tab tells you what it didn’t see.
- If the repository has a docs website from this extension, the check also tells you what is missing there, and new pages get a link in its menu.

## Write the first docs

For a repository without docs, Copilot can read the code and write three pages: an overview, a setup guide, and the architecture with a chart.

1. Open the repository in VS Code, and run **Copilot PR Review: Write the First Docs** from the Command Palette. If you want a website for the docs as well, click the globe above the list instead, and then **Let Copilot write the pages**.
2. Pick a Copilot model. A tab shows the pages the way they will look. **Edit text** lets you change them, and the checkmark decides whether a page is part of the pull request.
3. Choose a title and a name for the new branch, and click **Open pull request**. There, your team can review the pages like any other change.

Good to know:

- Copilot can be wrong, so read the pages first. It marks what the code doesn’t tell with TODO.
- Copilot sees the code that is on the default branch on GitHub. Of a large repository, it sees the names of the files, and the start of the most important ones. The tab tells you how much that was.
- Nothing changes in the folder on your computer.

## Write what’s new

From the pull requests that were merged, Copilot can write a page that tells your readers what is new.

1. Open the repository in VS Code, and run **Copilot PR Review: Write What’s New** from the Command Palette. You can also click the globe above the list, and then **Let Copilot write what’s new**.
2. Pick a Copilot model, and choose where to start: after the last section of the page, after the last release, 30 days ago, or on another day.
3. A tab shows the new section the way it will look. **Edit text** lets you change it. Below it are the merged pull requests that the text doesn’t mention.
4. Click **Open pull request**. Once that is merged, the section is at the top of `docs/whats-new.md`, and your docs website shows it. If the website is on the branch `gh-pages`, somebody has to click **Publish docs** first.

Good to know:

- Copilot goes by the titles and the descriptions. If they don’t say what changes for readers, it looks at the code of that pull request.
- If your docs have a page like `docs/changelog.md` or `docs/release-notes.md` already, the section goes there, in the same format.
- An invisible remark at the top of the page says until when it covers everything. The next section starts there.
- Numbers such as #41 lead to the pull requests. If your readers can’t open those, delete the numbers.
- Only what was merged into the default branch counts.

## Make a website from the docs

1. Open the repository in VS Code. Click the globe above the list, or run **Copilot PR Review: Set Up or Publish the Docs Website** from the Command Palette.
2. The tab tells you what the `docs` folder is for, and what a website still needs:
   - If there is no folder yet, or this extension has set it up, **Add these files** adds what is missing. Commit the files and open a pull request. From then on, every merge updates the website.
   - If MkDocs, Docusaurus, Sphinx, Jekyll or something else already makes a website from the folder, the folder stays as it is. You can choose pages, and **Publish docs** copies them to a branch of their own, `gh-pages`. Somebody has to click it again after a merge.
   - If nothing uses the folder yet, you see all of its files and decide between these two ways.
3. Follow the link to the settings of GitHub Pages, and choose what the tab says. This takes somebody who manages the repository.

Good to know:

- The website turns Markdown into pages in the reader’s browser, so there is nothing to build. It has a menu, a search, a dark theme and Mermaid charts.
- The menu is the list in `docs/SUMMARY.md`. You can change its order, names and groups. The website’s name is the title in `docs/index.html`.
- The scripts in `docs/site` are always the same, and the extension replaces them when it has newer ones. They take up about 3 MB, most of it for the charts.
- It shows pages the way GitHub does, except for formulas, footnotes and emoji names such as `:tada:`.
- The website of a private repository can be public. The tab tells you who can open it.

## What it sends and where

- **To Copilot:** when you start a review, the title, the description, the changes and the comments of that pull request, the rules of your team, and the code that Copilot looks up, but never files such as `.env`. When you click **Draft fixes and replies**, the open comments and the changed files. When you click **Write with Copilot**, your commit messages, the changes and the template. When you check the docs, the pull request and pages of the docs. When it writes the first docs, the names of all files and much of the code, but never files such as `.env`. When it writes what’s new, the titles, descriptions and labels of the merged pull requests, the changes of some of them, the start of the README, and the newest sections of the page.
- **To GitHub:** only what you send with **Post review**, **Save as a team rule**, **Resolve**, **Commit and reply**, **Merge**, **Open pull request**, **Commit to the pull request**, **Send as a comment** or **Publish docs**. The sign-in would allow more, because GitHub has no narrower permission for private repositories.

## When something goes wrong

| Message | What to do |
|---|---|
| Copilot offers no models here. | Sign in to Copilot, or ask an administrator about your license and the Copilot policies. |
| This extension isn’t allowed to use Copilot. | Somebody chose **Cancel** when VS Code asked. Try again, and choose **Allow**. |
| Copilot didn’t answer: … | Copilot turned the request down. The rest of the message is its reason, such as a used-up allowance. |
| Copilot’s answer can’t be read. | Try again, or pick another model. The Output panel shows the answer under **Copilot PR Review**. |
| Copilot couldn’t look beyond the changes, because … | The findings are only about the changes then. The rest of the message is the reason. A company’s network may block the address that the code comes from, which is `codeload.github.com` for github.com. |
| GitHub can’t find …, or your account can’t see it. | If you use several GitHub accounts, run **Manage Extension Account Preferences** from the Command Palette, and pick the right one. |
| GitHub answered 422: … | GitHub turned down what you wanted to post, and the rest of the message says why. Everything you wrote is still in the tab. |
| Git can’t push … | The rest of the message is Git’s reason. Often, somebody else pushed to the same branch, and you have to pull first. |
| GitHub answered: Expected branch to point to … | Somebody has pushed to the pull request in the meantime. Let Copilot draft the fixes or check the docs again. |
| … has changed, so this edit doesn’t fit anymore. | You have committed another change of the same lines. Let Copilot look at the file again. |
| GitHub answered 405: … | GitHub doesn’t merge the pull request, and the rest of the message says why. Often, an approval is missing or a check hasn’t passed. |
| … already adds to this page. | The last pull request with news is still open. Merge or close it first. |
| GitHub answered 422: Reference already exists | There is a branch with that name already. Choose another name for the new one. |
| Your account can’t change … | You need permission to push to that repository. |
| Git ignores …, so the website would never get it. | A rule in your `.gitignore` covers this file. If the rule is `site/`, for example, `/site/` leaves `docs/site` alone. |
| GitHub hasn’t published it yet. | The first time can take ten minutes. If it stays like this, GitHub Actions may be off, and [this test](pages-test/README.md) shows whether GitHub Pages can work without it. |
| … wasn’t pushed, so there is no pull request yet. | Git refused, and VS Code showed the reason in a message of its own. Solve that first, and click **Open pull request** again. |

## Working on the code

Press F5 in VS Code to run the extension from the source code. VS Code then ignores a company’s list of allowed extensions, so try the packaged one as well.

- `src` is the extension, and `webview` has the pages inside its tabs. A page has no access to VS Code, Git or GitHub. It only exchanges the messages in `src/messages.ts` with the extension.
- `site` is the docs website. `npm run compile` puts it into `dist/site`, together with the two libraries that it needs: marked for Markdown, and Mermaid for charts.
- `npm run test:unit` tests the parts that don’t need VS Code.
- `npm run test:vscode` tests the extension inside VS Code, in several windows at once. GitHub and Copilot are fake, so it posts nothing and uses nobody’s allowance. Git is real, but works only in a temporary folder. It downloads a copy of VS Code first. To use an installed one, put the path of its executable in `VSCODE_PATH`.
- `npm test` does both.
