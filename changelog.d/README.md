# Changelog fragments

A pull request that users will notice adds a file here instead of editing [CHANGELOG.md](../CHANGELOG.md). Pull requests that are open at the same time then never conflict over the changelog. A release gathers the files into CHANGELOG.md and deletes them.

Name the file after the branch, in lowercase words joined by hyphens: `drizzle-migrations.md`. Write each change as one list item on one line, however long, in the voice of CHANGELOG.md: what users get, not how the code does it.

```md
- PullSo now reads Drizzle migrations: each changed table shows as a box with the columns it adds, removes or changes.
```

A pull request that raises `TOUR_FORMAT` makes old tours build again, so it also adds `tour-format.md` with exactly this line. Two pull requests that both add it then merge without a conflict, and the release keeps the line once.

```md
- Tours made by an earlier version are built again the first time you open them, so Claude writes their explanations again. Your marks and notes stay.
```

A change users will not notice, such as a test, a script or a refactor, adds no fragment.

`npm run changelog` checks every fragment and prints the notes of the next release, in the order the fragments were committed. `npm test` runs the same check.
