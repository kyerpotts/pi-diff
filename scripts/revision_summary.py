from __future__ import annotations

import json
from collections import Counter
from pathlib import Path


def load_index(path: Path) -> dict:
    """Load the revision index from disk."""
    return json.loads(path.read_text(encoding="utf-8"))


def district_with_most_changes(districts: list[dict]) -> tuple[str, int] | None:
    """Return the district with the largest tracked change list."""
    if not districts:
        return None

    district = max(districts, key=lambda district: len(district["changes"]))
    return district["name"], len(district["changes"])


def summarize(index: dict) -> str:
    """Return a readable summary of district states and tracked changes."""
    districts = index["districts"]
    total_districts = len(districts)
    total_changes = sum(len(district["changes"]) for district in districts)
    status_counts = Counter(district["status"] for district in districts)
    active_statuses = sorted(status_counts)
    average_changes = total_changes / total_districts if total_districts else 0
    most_active = district_with_most_changes(districts)
    zero_change_districts = [district["name"] for district in districts if not district["changes"]]

    lines = [
        f"Revision {index['revision']}",
        f"Districts listed: {total_districts}",
        f"Changes tracked: {total_changes}",
        f"Average changes per district: {average_changes:.2f}",
        f"Unique statuses: {len(active_statuses)}",
    ]
    if most_active is not None:
        lines.append(f"Most active district: {most_active[0]} ({most_active[1]} changes)")
    if zero_change_districts:
        lines.append(
            "Districts with no tracked changes: " + ", ".join(sorted(zero_change_districts))
        )

    lines.append("")
    for district in districts:
        change_count = len(district["changes"])
        lines.append(f"- {district['name']}: {district['status']} ({change_count} changes)")

    lines.extend([
        "",
        "Status breakdown:",
    ])
    for status, count in sorted(status_counts.items()):
        lines.append(f"- {status}: {count}")

    return "\n".join(lines)


if __name__ == "__main__":
    index = load_index(Path("data/revision-index.json"))
    print(summarize(index))
