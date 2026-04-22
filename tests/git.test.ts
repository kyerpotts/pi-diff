import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { loadGitDiff } from "../extensions/pi-diff/git.ts";

function git(cwd: string, ...args: string[]) {
	execFileSync("git", args, {
		cwd,
		stdio: "pipe",
	});
}

async function createTempDir(prefix: string) {
	return await mkdtemp(join(tmpdir(), prefix));
}

async function createRepo(prefix: string) {
	const cwd = await createTempDir(prefix);
	git(cwd, "init", "-q");
	git(cwd, "config", "user.name", "pi-diff tests");
	git(cwd, "config", "user.email", "pi-diff-tests@example.com");
	return cwd;
}

test("loadGitDiff reports not_repo outside git worktrees", async (t) => {
	const cwd = await createTempDir("pi-diff-not-repo-");
	t.after(async () => {
		await rm(cwd, { recursive: true, force: true });
	});

	const state = await loadGitDiff(cwd);

	assert.equal(state.status, "not_repo");
	assert.equal(state.repoRoot, null);
	assert.equal(state.files.length, 0);
});

test("loadGitDiff reports tracked modifications and ignores untracked files", async (t) => {
	const cwd = await createRepo("pi-diff-git-head-");
	t.after(async () => {
		await rm(cwd, { recursive: true, force: true });
	});

	await writeFile(join(cwd, "tracked.txt"), ["one", "two"].join("\n"));
	git(cwd, "add", "tracked.txt");
	git(cwd, "commit", "-qm", "initial");

	await writeFile(join(cwd, "tracked.txt"), ["one", "changed"].join("\n"));
	await writeFile(join(cwd, "untracked.txt"), "ignored\n");

	const state = await loadGitDiff(cwd);

	assert.equal(state.status, "ready");
	assert.equal(state.files.length, 1);
	assert.equal(state.files[0]?.path, "tracked.txt");
	assert.equal(state.files[0]?.kind, "modified");
	assert.equal(state.files[0]?.additions, 1);
	assert.equal(state.files[0]?.removals, 1);
	assert.equal(state.totalAdditions, 1);
	assert.equal(state.totalRemovals, 1);
});

test("loadGitDiff reports staged files as created before the first commit", async (t) => {
	const cwd = await createRepo("pi-diff-git-no-head-");
	t.after(async () => {
		await rm(cwd, { recursive: true, force: true });
	});

	await writeFile(join(cwd, "staged.txt"), "hello\n");
	git(cwd, "add", "staged.txt");

	const state = await loadGitDiff(cwd);

	assert.equal(state.status, "ready");
	assert.equal(state.files.length, 1);
	assert.equal(state.files[0]?.path, "staged.txt");
	assert.equal(state.files[0]?.kind, "created");
	assert.equal(state.files[0]?.additions, 2);
	assert.equal(state.files[0]?.removals, 0);
	assert.equal(state.totalAdditions, 2);
	assert.equal(state.totalRemovals, 0);
});

test("loadGitDiff reports tracked deletions", async (t) => {
	const cwd = await createRepo("pi-diff-git-delete-");
	t.after(async () => {
		await rm(cwd, { recursive: true, force: true });
	});

	await writeFile(join(cwd, "tracked.txt"), "gone\n");
	git(cwd, "add", "tracked.txt");
	git(cwd, "commit", "-qm", "initial");
	await unlink(join(cwd, "tracked.txt"));

	const state = await loadGitDiff(cwd);

	assert.equal(state.status, "ready");
	assert.equal(state.files.length, 1);
	assert.equal(state.files[0]?.path, "tracked.txt");
	assert.equal(state.files[0]?.kind, "deleted");
	assert.equal(state.files[0]?.additions, 0);
	assert.equal(state.files[0]?.removals, 2);
	assert.equal(state.totalAdditions, 0);
	assert.equal(state.totalRemovals, 2);
});
