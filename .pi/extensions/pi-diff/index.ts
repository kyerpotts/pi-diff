import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import activate from "../../../extensions/pi-diff/index.ts";

type SettingsFile = {
	packages?: Array<string | { source?: string; extensions?: unknown[] }>;
};

const REPO_ID = "github.com/kyerpotts/pi-diff";
const SETTINGS_PATHS = [
	path.join(os.homedir(), ".pi/agent/settings.json"),
	path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../settings.json"),
];
const INSTALLED_PACKAGE_ENTRY = path.join(
	os.homedir(),
	".pi/agent/git",
	REPO_ID,
	"extensions/pi-diff/index.ts",
);

function normalizePackageSource(source: string) {
	let normalized = source.trim();
	if (normalized.startsWith("git:")) normalized = normalized.slice(4);
	if (normalized.startsWith("https://")) normalized = normalized.slice(8);
	if (normalized.startsWith("http://")) normalized = normalized.slice(7);
	if (normalized.startsWith("ssh://")) normalized = normalized.slice(6);
	if (normalized.startsWith("git@github.com:")) normalized = `github.com/${normalized.slice("git@github.com:".length)}`;
	if (normalized.endsWith(".git")) normalized = normalized.slice(0, -4);
	if (normalized.endsWith("/")) normalized = normalized.slice(0, -1);
	return normalized.replace(/@[^/]+$/, "");
}

function hasInstalledPackageConfigured() {
	for (const settingsPath of SETTINGS_PATHS) {
		if (!fs.existsSync(settingsPath)) continue;
		try {
			const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8")) as SettingsFile;
			for (const entry of settings.packages ?? []) {
				const source = typeof entry === "string" ? entry : entry.source;
				if (!source || normalizePackageSource(source) !== REPO_ID) continue;
				if (typeof entry !== "string" && Array.isArray(entry.extensions) && entry.extensions.length === 0) {
					continue;
				}
				return true;
			}
		} catch {
			continue;
		}
	}
	return false;
}

function shouldDeferToInstalledPackage() {
	if (process.env.PI_DIFF_USE_LOCAL_EXTENSION === "1") return false;
	return hasInstalledPackageConfigured() && fs.existsSync(INSTALLED_PACKAGE_ENTRY);
}

export default function (pi: ExtensionAPI) {
	if (shouldDeferToInstalledPackage()) return;
	return activate(pi);
}
