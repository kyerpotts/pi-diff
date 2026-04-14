import { readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";

export async function readTextIfExists(path: string): Promise<string | null> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		return null;
	}
}

export function normalizeToolPath(path: string) {
	return path.startsWith("@") ? path.slice(1) : path;
}

export function resolveToolPath(cwd: string, path: string) {
	return resolve(cwd, normalizeToolPath(path));
}

export function toDisplayPath(cwd: string, absolutePath: string) {
	const rel = relative(cwd, absolutePath);
	if (rel === "") return ".";
	if (rel.startsWith("..")) return absolutePath;
	return rel;
}

export function summarizePrompt(prompt: string) {
	const compact = prompt.replace(/\s+/g, " ").trim();
	return compact.length <= 120 ? compact : `${compact.slice(0, 117)}...`;
}
