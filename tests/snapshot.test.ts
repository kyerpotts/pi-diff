import assert from "node:assert/strict";
import test from "node:test";
import { buildChange, diffSnapshots, type SnapshotEntry, type WorkspaceSnapshot } from "../extensions/pi-diff/snapshot.ts";

function textEntry(absolutePath: string, displayPath: string, content: string): SnapshotEntry {
	return {
		absolutePath,
		displayPath,
		content,
		isBinary: false,
	};
}

test("diffSnapshots reports created, modified, and deleted files in path order", () => {
	const before: WorkspaceSnapshot = {
		files: new Map([
			["/repo/b.txt", textEntry("/repo/b.txt", "b.txt", "before")],
			["/repo/c.txt", textEntry("/repo/c.txt", "c.txt", "removed")],
		]),
	};
	const after: WorkspaceSnapshot = {
		files: new Map([
			["/repo/a.txt", textEntry("/repo/a.txt", "a.txt", "created")],
			["/repo/b.txt", textEntry("/repo/b.txt", "b.txt", "after")],
		]),
	};

	const changes = diffSnapshots(before, after);

	assert.deepEqual(
		changes.map((change) => [change.path, change.kind]),
		[
			["a.txt", "created"],
			["b.txt", "modified"],
			["c.txt", "deleted"],
		],
	);
});

test("buildChange emits placeholder lines for binary-to-text transitions", () => {
	const change = buildChange(
		{
			absolutePath: "/repo/file.bin",
			displayPath: "file.bin",
			content: null,
			isBinary: true,
		},
		{
			absolutePath: "/repo/file.bin",
			displayPath: "file.bin",
			content: "now text",
			isBinary: false,
		},
	);

	assert.ok(change);
	assert.equal(change.kind, "modified");
	assert.equal(change.additions, 1);
	assert.equal(change.removals, 1);
	assert.deepEqual(change.inlineLines, [
		{ kind: "remove", oldLine: 1, text: "[binary file before change]" },
		{ kind: "add", newLine: 1, text: "[text file after change]" },
	]);
});
