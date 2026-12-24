const gitDir = (await Bun.$`git rev-parse --git-dir`.quiet().nothrow()).exitCode

if (gitDir === 0) await Bun.$`git config core.hooksPath .githooks`
