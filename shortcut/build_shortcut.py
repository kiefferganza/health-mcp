#!/usr/bin/env python3
"""Generates the unsigned "Sync Health" Shortcut plist described in docs/shortcut.md.

Usage:
    python3 shortcut/build_shortcut.py [--url URL] [--out PATH]
    shortcuts sign --mode anyone --input <unsigned> --output "shortcut/Sync Health.shortcut"

No secret goes in the file: the ingest token is a placeholder Text action, and an import question
asks for the real token when the Shortcut is added on the iPhone.
"""

import argparse
import plistlib
import uuid

DEFAULT_URL = "PASTE_INGEST_URL_HERE"
TOKEN_PLACEHOLDER = "PASTE_INGEST_TOKEN_HERE"
ISO_WITH_OFFSET = "yyyy-MM-dd'T'HH:mm:ssXXXXX"
OBJ = "￼"  # object-replacement character marking a variable inside a text field


def new_id() -> str:
    return str(uuid.uuid4()).upper()


def action(identifier: str, **params) -> dict:
    return {"WFWorkflowActionIdentifier": f"is.workflow.actions.{identifier}", "WFWorkflowActionParameters": params}


# ---- variable references -------------------------------------------------------------------

def output_ref(uuid_: str, name: str, aggr=None) -> dict:
    ref = {"Type": "ActionOutput", "OutputUUID": uuid_, "OutputName": name}
    if aggr:
        ref["Aggrandizements"] = aggr
    return ref


def prop(name: str) -> dict:
    return {"Type": "WFPropertyVariableAggrandizement", "PropertyName": name}


def iso_date() -> dict:
    return {
        "Type": "WFDateFormatVariableAggrandizement",
        "WFDateFormatStyle": "Custom",
        "WFDateFormat": ISO_WITH_OFFSET,
        "WFISO8601IncludeTime": False,
    }


def attachment(ref: dict) -> dict:
    return {"Value": ref, "WFSerializationType": "WFTextTokenAttachment"}


def token_string(*parts) -> dict:
    """Builds a WFTextTokenString from literal strings and variable-reference dicts."""
    text = ""
    attachments = {}
    for part in parts:
        if isinstance(part, str):
            text += part
        else:
            pos = len(text.encode("utf-16-le")) // 2
            attachments[f"{{{pos}, 1}}"] = part
            text += OBJ
    value = {"string": text}
    if attachments:
        value["attachmentsByRange"] = attachments
    return {"Value": value, "WFSerializationType": "WFTextTokenString"}


def dict_field(items) -> dict:
    """items: (key, value_token_string, item_type) with item_type 0 = Text."""
    return {
        "Value": {
            "WFDictionaryFieldValueItems": [
                {"WFItemType": t, "WFKey": token_string(k), "WFValue": v} for k, v, t in items
            ]
        },
        "WFSerializationType": "WFDictionaryFieldValue",
    }


# ---- Health ------------------------------------------------------------------------------------

def find_health_samples(
    uuid_: str, health_type: str, days: int = 7, limit: "int | None" = None, zepp_only: bool = True
) -> dict:
    """Find Health Samples: Type is <type>, Start Date is in the last <days> days, Source is Zepp.

    zepp_only=False drops the Source row: Shortcuts reports no source for sleep samples, so the
    filter would return nothing.

    With a limit, the newest samples are kept (sorted latest first); otherwise oldest first, no limit.
    """
    limits = (
        {"WFContentItemSortOrder": "Latest First", "WFContentItemLimitEnabled": True, "WFContentItemLimitNumber": limit}
        if limit
        else {"WFContentItemSortOrder": "Oldest First", "WFContentItemLimitEnabled": False}
    )
    filters = [
        {
            "Bounded": True,
            "Operator": 4,
            "Property": "Type",
            "Removable": False,
            "Values": {"Enumeration": {"Value": health_type, "WFSerializationType": "WFStringSubstitutableState"}},
        },
        {
            "Bounded": True,
            "Operator": 1001,  # is in the last
            "Property": "Start Date",
            "Removable": True,
            "Values": {"Number": str(days), "Unit": 16},  # 16 = days (NSCalendarUnitDay)
        },
    ]
    if zepp_only:
        filters.append(
            {
                "Bounded": True,
                "Operator": 4,
                "Property": "Source",
                "Removable": True,
                "Values": {"String": "Zepp", "Unit": 4},
            }
        )
    return action(
        "filter.health.quantity",
        UUID=uuid_,
        WFContentItemFilter={
            "Value": {
                "WFActionParameterFilterPrefix": 1,
                "WFContentPredicateBoundedDate": False,
                "WFActionParameterFilterTemplates": filters,
            },
            "WFSerializationType": "WFContentPredicateTableTemplate",
        },
        WFContentItemSortProperty="Start Date",
        **limits,
    )


def column(find_id: str, aggr: list) -> tuple[dict, str]:
    """Combine Text over one property of every sample, joined with "|". Returns (action, uuid)."""
    combine_id = new_id()
    return (
        action(
            "text.combine",
            UUID=combine_id,
            WFTextSeparator="Custom",
            WFTextCustomSeparator="|",
            text=attachment(output_ref(find_id, "Health Samples", aggr)),
        ),
        combine_id,
    )


def metric_block(
    health_type: str, columns, days: int = 7, limit: "int | None" = None, zepp_only: bool = True
) -> tuple[list, dict]:
    """Find samples, then one Combine Text per column. No per-sample loop, so it stays fast.

    columns: (json_key, aggrandizements). Returns (actions, {json_key: combine uuid}).
    """
    find_id = new_id()
    source = "Zepp samples" if zepp_only else "samples from any source (Shortcuts reports none for sleep)"
    scope = f"the newest {limit} {source} from the last {days} days" if limit else f"{source} from the last {days} days"
    acts = [
        action("comment", WFCommentActionText=f"{health_type}: {scope}, one |-joined column per field."),
        find_health_samples(find_id, health_type, days, limit, zepp_only),
    ]
    ids = {}
    for key, aggr in columns:
        act, combine_id = column(find_id, aggr)
        acts.append(act)
        ids[key] = combine_id
    return acts, ids


def columns_json(ids: dict) -> list:
    """Token-string parts for {"key":"<combined>",...}."""
    parts: list = ["{"]
    for i, (key, combine_id) in enumerate(ids.items()):
        parts += [("," if i else "") + f'"{key}":"', output_ref(combine_id, "Combined Text"), '"']
    parts.append("}")
    return parts


def build(url: str) -> dict:
    token_id, url_id, now_id, start_id, payload_id, response_id = (new_id() for _ in range(6))

    start = [prop("Start Date"), iso_date()]
    end = [prop("End Date"), iso_date()]
    value = [prop("Value")]

    steps, steps_ids = metric_block("Steps", [("start", start), ("end", end), ("value", value)])
    # Heart rate is capped: 7 days of it stalls the phone. The server only replaces stored heart rate
    # from the earliest sample sent, so the older days are kept.
    heart, heart_ids = metric_block("Heart Rate", [("start", start), ("value", value)], days=2, limit=1500)
    sleep, sleep_ids = metric_block("Sleep", [("start", start), ("end", end), ("stage", value)], zepp_only=False)

    now_iso = output_ref(now_id, "Date", [iso_date()])
    payload = token_string(
        '{"schemaVersion":2,"sentAt":"', now_iso,
        '","window":{"start":"', output_ref(start_id, "Adjusted Date", [iso_date()]),
        '","end":"', now_iso,
        '"},"steps":', *columns_json(steps_ids),
        ',"heartRate":', *columns_json(heart_ids),
        ',"sleep":', *columns_json(sleep_ids),
        "}",
    )

    actions = [
        action(
            "comment",
            WFCommentActionText=(
                "Sync Health: sends the last 7 days of Zepp steps, heart rate and sleep from Apple Health "
                "to health-mcp. Resending overlapping days is harmless. Workouts are not sent yet; see "
                "docs/shortcut.md. The next two actions hold your INGEST_TOKEN and ingest URL (asked for on import)."
            ),
        ),
        action("gettext", UUID=token_id, WFTextActionText=TOKEN_PLACEHOLDER),
        action("gettext", UUID=url_id, WFTextActionText=url),
        action("date", UUID=now_id, WFDateActionMode="Current Date"),
        action(
            "adjustdate",
            UUID=start_id,
            WFDate=token_string(output_ref(now_id, "Date")),
            WFAdjustOperation="Subtract",
            WFDuration={"Value": {"Magnitude": "7", "Unit": "days"}, "WFSerializationType": "WFQuantityFieldValue"},
        ),
        *steps,
        *heart,
        *sleep,
        action("gettext", UUID=payload_id, WFTextActionText=payload),
        action(
            "downloadurl",
            UUID=response_id,
            WFURL=token_string(output_ref(url_id, "Text")),
            WFHTTPMethod="POST",
            WFHTTPBodyType="File",
            WFRequestVariable=attachment(output_ref(payload_id, "Text")),
            WFHTTPHeaders=dict_field(
                [
                    ("Authorization", token_string("Bearer ", output_ref(token_id, "Text")), 0),
                    ("Content-Type", token_string("application/json"), 0),
                ]
            ),
        ),
        action(
            "notification",
            UUID=new_id(),
            WFNotificationActionTitle="Sync Health",
            WFNotificationActionBody=token_string(output_ref(response_id, "Contents of URL")),
        ),
    ]

    def index_of(uuid: str) -> int:
        return next(i for i, a in enumerate(actions) if a["WFWorkflowActionParameters"].get("UUID") == uuid)

    return {
        "WFWorkflowName": "Sync Health",
        "WFWorkflowActions": actions,
        "WFWorkflowClientVersion": "2700.0.4",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowIcon": {"WFWorkflowIconGlyphNumber": 59836, "WFWorkflowIconStartColor": 4282601983},
        "WFWorkflowImportQuestions": [
            {
                "ActionIndex": index_of(token_id),
                "Category": "Parameter",
                "Parameter": "WFTextActionText",
                "DefaultValue": TOKEN_PLACEHOLDER,
                "Text": "Paste your INGEST_TOKEN (the value set in Vercel). It is sent as the Bearer token to /api/ingest.",
            },
            {
                "ActionIndex": index_of(url_id),
                "Category": "Parameter",
                "Parameter": "WFTextActionText",
                "DefaultValue": url,
                "Text": "Paste your ingest URL, e.g. https://<your-app>.vercel.app/api/ingest",
            },
        ],
        "WFWorkflowInputContentItemClasses": [],
        "WFWorkflowOutputContentItemClasses": [],
        "WFWorkflowTypes": [],
        "WFWorkflowHasOutputFallback": False,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--out", default="Sync Health.unsigned.shortcut")
    args = parser.parse_args()
    with open(args.out, "wb") as f:
        plistlib.dump(build(args.url), f, fmt=plistlib.FMT_XML)
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
