import assert from "node:assert/strict";
import test from "node:test";
import { buildInlineDiff } from "../extensions/pi-diff/inline-diff.ts";

test("buildInlineDiff reports single-line replacements with stable line numbers", () => {
	const result = buildInlineDiff(
		["alpha", "beta", "gamma"].join("\n"),
		["alpha", "beta changed", "gamma"].join("\n"),
	);

	assert.equal(result.additions, 1);
	assert.equal(result.removals, 1);
	assert.equal(result.approximate, false);
	assert.deepEqual(result.inlineLines, [
		{ kind: "equal", oldLine: 1, newLine: 1, text: "alpha" },
		{ kind: "remove", oldLine: 2, newLine: undefined, text: "beta" },
		{ kind: "add", oldLine: undefined, newLine: 2, text: "beta changed" },
		{ kind: "equal", oldLine: 3, newLine: 3, text: "gamma" },
	]);
});

test("buildInlineDiff falls back to approximate mode for oversized diffs", () => {
	const oldLines = ["shared prefix", ...Array.from({ length: 4_000 }, (_, i) => `old ${i}`), "shared suffix"];
	const newLines = ["shared prefix", ...Array.from({ length: 4_000 }, (_, i) => `new ${i}`), "shared suffix"];
	const result = buildInlineDiff(oldLines.join("\n"), newLines.join("\n"));

	assert.equal(result.approximate, true);
	assert.equal(result.additions, 4_000);
	assert.equal(result.removals, 4_000);
	assert.deepEqual(result.inlineLines[0], { kind: "equal", oldLine: 1, newLine: 1, text: "shared prefix" });
	assert.deepEqual(result.inlineLines.at(-1), {
		kind: "equal",
		oldLine: 4_002,
		newLine: 4_002,
		text: "shared suffix",
	});
});
