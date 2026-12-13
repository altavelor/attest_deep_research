import { CLAIMS_HEADING } from "./branchClaims";

const MAX_DATA_TABLE_ROWS = 24;

export const DATA_TABLE_INSTRUCTION =
  "When the task concerns change over time or a comparison, also list the figures you found " +
  `in one Markdown table in the findings, before ${CLAIMS_HEADING}. ` +
  "State the unit and period of each figure. " +
  `Give one value per row with its citation, at most ${MAX_DATA_TABLE_ROWS} rows.`;
