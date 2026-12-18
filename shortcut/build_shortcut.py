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

DEFAULT_URL = "https://health-mcp-mocha-six.vercel.app/api/ingest"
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


def repeat_item(aggr=None) -> dict:
    ref = {"Type": "Variable", "VariableName": "Repeat Item"}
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
    """items: (key, value_token_string, item_type) with item_type 0 = Text, 3 = Number."""
    return {
        "Value": {
            "WFDictionaryFieldValueItems": [
                {"WFItemType": t, "WFKey": token_string(k), "WFValue": v} for k, v, t in items
            ]
        },
        "WFSerializationType": "WFDictionaryFieldValue",
    }


# ---- Health ------------------------------------------------------------------------------------

def find_health_samples(uuid_: str, health_type: str) -> dict:
    """Find Health Samples: Type is <type>, Start Date is in the last 7 days, Source is Zepp."""
    return action(
        "filter.health.quantity",
        UUID=uuid_,
        WFContentItemFilter={
            "Value": {
                "WFActionParameterFilterPrefix": 1,
                "WFContentPredicateBoundedDate": False,
                "WFActionParameterFilterTemplates": [
                    {
                        "Bounded": True,
                        "Operator": 4,
                        "Property": "Type",
                        "Removable": False,
                        "Values": {
                            "Enumeration": {"Value": health_type, "WFSerializationType": "WFStringSubstitutableState"}
                        },
                    },
                    {
                        "Bounded": True,
                        "Operator": 1001,  # is in the last
                        "Property": "Start Date",
                        "Removable": True,
                        "Values": {"Number": "7", "Unit": 16},  # 16 = days (NSCalendarUnitDay)
                    },
                    {
                        "Bounded": True,
                        "Operator": 4,
                        "Property": "Source",
                        "Removable": True,
                        "Values": {"String": "Zepp", "Unit": 4},
                    },
                ],
            },
            "WFSerializationType": "WFContentPredicateTableTemplate",
        },
        WFContentItemSortProperty="Start Date",
        WFContentItemSortOrder="Oldest First",
        WFContentItemLimitEnabled=False,
    )


def metric_block(health_type: str, fields) -> tuple[list, str]:
    """Find samples, turn each into a dictionary, join them with commas. Returns (actions, combine uuid)."""
    find_id, group, results_id, combine_id = new_id(), new_id(), new_id(), new_id()
    acts = [
        action("comment", WFCommentActionText=f"{health_type}: Zepp samples from the last 7 days, as JSON objects."),
        find_health_samples(find_id, health_type),
        action(
            "repeat.each",
            GroupingIdentifier=group,
            WFControlFlowMode=0,
            WFInput=attachment(output_ref(find_id, "Health Samples")),
        ),
        action("dictionary", UUID=new_id(), WFItems=dict_field(fields)),
        action("repeat.each", UUID=results_id, GroupingIdentifier=group, WFControlFlowMode=2),
        action(
            "text.combine",
            UUID=combine_id,
            WFTextSeparator="Custom",
            WFTextCustomSeparator=",",
            text=attachment(output_ref(results_id, "Repeat Results")),
        ),
    ]
    return acts, combine_id


def build(url: str) -> dict:
    token_id, now_id, start_id, payload_id, response_id = (new_id() for _ in range(5))

    start = token_string(repeat_item([prop("Start Date"), iso_date()]))
    end = token_string(repeat_item([prop("End Date"), iso_date()]))
    number_value = token_string(repeat_item([prop("Value")]))

    steps, steps_id = metric_block("Steps", [("start", start, 0), ("end", end, 0), ("value", number_value, 3)])
    heart, heart_id = metric_block("Heart Rate", [("start", start, 0), ("value", number_value, 3)])
    sleep, sleep_id = metric_block("Sleep", [("start", start, 0), ("end", end, 0), ("stage", number_value, 0)])

    now_iso = output_ref(now_id, "Date", [iso_date()])
    payload = token_string(
        '{"schemaVersion":1,"sentAt":"', now_iso,
        '","window":{"start":"', output_ref(start_id, "Adjusted Date", [iso_date()]),
        '","end":"', now_iso,
        '"},"steps":[', output_ref(steps_id, "Combined Text"),
        '],"heartRate":[', output_ref(heart_id, "Combined Text"),
        '],"sleep":[', output_ref(sleep_id, "Combined Text"),
        "]}",
    )

    actions = [
        action(
            "comment",
            WFCommentActionText=(
                "Sync Health: sends the last 7 days of Zepp steps, heart rate and sleep from Apple Health "
                "to health-mcp. Resending overlapping days is harmless. Workouts are not sent yet; see "
                "docs/shortcut.md. The next action holds your INGEST_TOKEN (asked for on import)."
            ),
        ),
        action("gettext", UUID=token_id, WFTextActionText=TOKEN_PLACEHOLDER),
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
            WFURL=url,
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

    token_index = next(i for i, a in enumerate(actions) if a["WFWorkflowActionParameters"].get("UUID") == token_id)
    return {
        "WFWorkflowName": "Sync Health",
        "WFWorkflowActions": actions,
        "WFWorkflowClientVersion": "2700.0.4",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowIcon": {"WFWorkflowIconGlyphNumber": 59836, "WFWorkflowIconStartColor": 4282601983},
        "WFWorkflowImportQuestions": [
            {
                "ActionIndex": token_index,
                "Category": "Parameter",
                "Parameter": "WFTextActionText",
                "DefaultValue": TOKEN_PLACEHOLDER,
                "Text": "Paste your INGEST_TOKEN (the value set in Vercel). It is sent as the Bearer token to /api/ingest.",
            }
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
