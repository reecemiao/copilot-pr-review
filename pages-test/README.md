# Does GitHub Pages publish while GitHub Actions is off?

The docs website can only work if it does, and GitHub’s own pages disagree about it. The `docs` folder here holds a one-page site to find out with. Nothing on it is private.

Run the test on the GitHub that the docs website is meant for, because the answer can differ between github.com, GHE.com and a server of your own.

1. Create a new repository.
2. In **Settings → Actions → General**, select the option that disables Actions, and save. Do this before anything is published, or the test proves nothing. If your organization already keeps Actions off, there is nothing to change.
3. Copy the `docs` folder to the top of the repository, commit it to the default branch and push. Check that `docs/.nojekyll` is there too, because some tools skip files that start with a dot.
4. In **Settings → Pages**, choose **Deploy from a branch**, then the default branch and the **/docs** folder, and save.
5. Wait ten minutes, and open the address that **Settings → Pages** shows.
6. Change version 1 to version 2 in `docs/index.html`, commit and push. Wait ten minutes again, and reload the page without the cache (Ctrl+F5).

| What you see | What it means |
|---|---|
| Version 2, and “Yes” about Markdown | Pages publishes while Actions is off, so the docs website can work. |
| Version 1, even after step 6 | The first version was published, but later changes aren’t. The docs website can’t work like this. |
| No site, or “No” about Markdown | Pages didn’t accept `docs/.nojekyll`. Add an empty `.nojekyll` at the top of the repository as well, push, and look again after ten minutes. If that helps, the extension has to add the file in both places. If not, the docs website can’t work like this. |
| No **Pages** in the settings | Pages is switched off for your organization, and only an administrator can change that. |

You can delete the repository afterwards.
