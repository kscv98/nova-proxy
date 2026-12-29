// Nova Proxy - the list of versions
//
// Every commit is a version: 1.0, 1.1 ... 1.9, 2.0 and so on. The list comes from the
// project's own git history, so nobody has to keep it up to date, and the newest
// one listed is always the one that's really running.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Date, then the whole message. Not git's own title (%s): without a blank line after
// the first line, git counts the notes as part of the title.
const FORMAT = "%cI%x1f%B";

// Commit notes are wrapped at about 75 characters: join them back into whole points.
function readNotes(body) {
	const notes = [];
	let joining = false;
	for (const raw of body.split("\n")) {
		const line = raw.trim();
		if (/^[\w-]+-by: /i.test(line)) continue; // "Co-Authored-By: ..." has an email address
		if (!line) { joining = false; continue; }
		const point = line.match(/^[-*] (.*)/);
		if (point) notes.push(point[1]);
		else if (joining) notes[notes.length - 1] += " " + line;
		else notes.push(line);
		joining = true;
	}
	return notes;
}

// 0 -> "1.0", 9 -> "1.9", 10 -> "2.0". Whole-number math, so no 1.2000000000000002.
const versionNumber = (index) => `${1 + Math.floor(index / 10)}.${index % 10}`;

// Newest first.
export function parseVersions(log) {
	const commits = log.split("\0").filter((entry) => entry.trim());
	return commits.map((entry, i) => {
		const [date, message] = entry.split("\x1f");
		const [title, ...body] = message.trim().split("\n");
		return { number: versionNumber(commits.length - 1 - i), date: date.trim(), title: title.trim(), notes: readNotes(body.join("\n")) };
	});
}

// An empty list if this copy of Nova wasn't downloaded with git.
export async function readVersions(folder) {
	try {
		// On a server, Nova may run as a different user than the one who downloaded it;
		// git refuses that unless told the folder is fine.
		const { stdout } = await promisify(execFile)("git", ["-c", "safe.directory=*", "log", "-z", "--first-parent", `--format=${FORMAT}`],
			{ cwd: folder, timeout: 5000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
		return parseVersions(stdout);
	} catch {
		return [];
	}
}
