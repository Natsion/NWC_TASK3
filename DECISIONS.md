# How Verity decides what to trust

## Protect the existing dataset

An upload starts in staging. The manager checks the field mapping and preview before processing. Verity rejects malformed files as a whole because skipping even one malformed row can hide a listing or shift values into the wrong fields.

Confirmation runs normalization, validation, matching, scoring and audit writes in one SQLite transaction. Failure rolls back the complete batch. Each successful row gets a new internal property ID, even when an incoming ID already exists. Every source retains its original cells and unmapped columns.

A match between imports puts the **incoming** property on hold. The earlier clean property remains available until a reviewer explicitly changes it. Within one import, both sides of a possible match wait for review. Only records with **Clean** status enter the clean export. Exports cover all imports in the workspace.

## Fix formatting and preserve uncertainty

| Decision | Examples and rationale |
| --- | --- |
| Fix automatically | Standardize spacing, casing, reviewed city aliases, street suffixes, state codes and known source labels. Parse unambiguous amounts, floor areas and calendar dates. Preserve house numbers. Log each field whose representation changes. |
| Retain ZIP evidence | Store the five-digit ZIP as text, including leading zeroes. Keep ZIP+4 in the original row. Never pad short codes or infer a ZIP from a city. Flag missing and malformed codes. |
| Review missing data | Require address, city, state, ZIP and price. Flag empty beds, baths, square feet, ARV, repair estimate and listing date only when their columns are mapped. A blank means unknown. |
| Review possible anomalies | A $12 listing, a mansion and a studio can each be real. Keep the submitted value and show which threshold it crossed. |
| Quarantine critical failures | Reject missing addresses, addresses without a street name, malformed dates or numbers, nonpositive prices, ARV or floor areas, negative repairs or room counts, fractional bedrooms and room counts over 100. Retain the record for correction. |

These are US residential defaults. Review prices outside $25,000–$2,500,000, areas outside 350–10,000 square feet, prices per square foot outside $10–$2,000 and bedroom or bathroom counts above eight.

With at least eight positive prices in one city and state, compare each price with the batch median. Flag deviations larger than the greater of **6 × 1.4826 × median absolute deviation** and **75% of the median**. The floor keeps repeated prices from making the test too sensitive. Extreme prices and areas take precedence over derived price checks.

If a ZIP appears with one city and state at least four times and in at least 80% of its usable rows, flag other locations for verification. A ZIP can span cities. Repeated errors can also skew the batch. These checks cannot verify an address against postal records.

## Let reviewers decide

For `03/10/2025`, both March 10 and October 3 are possible. Verity preserves the input and shows both readings. **Approve** explicitly accepts month first. **Edit** lets the reviewer enter the verified ISO date. Neither separator nor source selects an interpretation automatically.

**Reject** leaves the value untouched and quarantines the property. Correct it in Property Records to run the checks again. **Defer** leaves the issue open. A reviewer may accept a legitimate outlier or optional blank as a false positive. Invalid values, ambiguous dates and missing required fields still need correction.

## Compare properties before consolidating

Compare rows sharing a house number and either city or ZIP. Conflicting states, units, directional markers, numbered streets or known street suffixes block the match. RapidFuzz street similarity must reach 85%. Different names shorter than five characters stay separate. Price does not identify a building.

| Matching signal | Maximum points |
| --- | --- |
| House number | 25 |
| Street | 29 |
| City | 15 |
| State | 10 |
| ZIP | 10 |
| Floor area | 5 |
| Bedrooms and bathrooms | 5 |
| Both sources recognized | 1 |

Partial street and floor area agreement earn reduced credit. Missing evidence earns zero. Scores below 70 stay separate. Scores from 70, 85 and 95 qualify as possible, high and very high confidence respectively. These scores rank evidence. They are not probabilities.

A group counts all records connected by candidate pairs. If A matches B and B matches C, that is one group with two decisions. Every merge requires confirmation, even at 100. The reviewer can keep a pair separate, pick values field by field or enter a correction. A merge retains the earlier record ID and links all contributing originals to it. Verity reruns the checks before allowing export.

## Prefer sources by field

* **Identity and characteristics** follow County Records → Partner Feed → Legacy System → Agent Spreadsheet → Manual Entry. Recorded property details usually change slowly.
* **Asking price** follows Partner Feed → Agent Spreadsheet → Manual Entry → Legacy System → County Records. A current listing better reflects the seller’s asking price than an assessment.

These are suggestions. Verity checks freshness using the update date, falling back to the listing date. The limits are 90 days for prices and 365 days for property details. Stale, missing or future dates, unknown or combined sources and flagged values can block a recommendation. Conflicting identity or room details require a decision. Price or area differences above 5% of the smaller value also require manual selection.

## Make the score reproducible

Start each property at 100. Deduct the largest unresolved penalty per field, then deduct 15 once for any unresolved duplicate relationships. Clamp at zero.

| Condition | Deduction |
| --- | --- |
| Critical invalid value | 30 |
| Missing required field, including address | 15 |
| Suspicious value, ambiguous date or malformed ZIP | 10 |
| Missing optional field | 5 |

The before score also deducts two points per reformatted field, capped at ten. For example, a missing ZIP, three possible matches and two formatting fixes produce 66 before processing and 70 afterward. Resolving all three matches lifts the score to 85. A verified ZIP restores 100.

The initial average covers all received rows. The current average includes quarantined records and excludes retired merge copies. Source averages use the surviving record’s source label. Compare import snapshots over time because later human decisions change live scores.

Completeness measures filled required and mapped optional cells. Accepting an optional blank can restore score points while leaving completeness unchanged. Validity, consistency and uniqueness measure the shares of active records free of invalid fields, suspicious values and unresolved duplicate links respectively. Each problem category counts a property once. The review queue counts individual decisions.

## Keep the evidence available

The append-only audit records changes, actors, reasons, rules and human or AI involvement. Settings lets each reviewer choose a display name for future decisions in this browser. It defaults to Reviewer and does not authenticate the operator. Protect the SQLite file and exports as sensitive data. Import CSV cells as text in spreadsheet tools to preserve leading zeroes and prevent formula interpretation.

Setting `OPENAI_API_KEY` enables optional external explanations. The request uses aggregate counts, rule evidence, relevant numeric observations or match points and conflicting field names. It excludes raw rows, property identifiers, street addresses and filenames. Structured response checks limit unsupported claims. The model has no write access. Missing credentials, timeouts and invalid answers fall back to local rule explanations.
