/**
 * Allowed values for employee attributes. Rules match exact values, so the UI only offers these
 * (title is the one free-text field: no rule reads it). Shared by Onboard and Change attributes.
 */
export type Option = readonly [value: string, label: string];

export const OPT = {
  department: ["Engineering", "Sales", "Operations", "Design", "Executive"].map((v) => [v, v] as const),
  country: [
    ["US", "United States"],
    ["GB", "United Kingdom"],
    ["DE", "Germany"],
    ["IN", "India"],
  ],
  state: "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY"
    .split(" ")
    .map((v) => [v, v] as const),
  employmentType: [
    ["full_time", "Full-time"],
    ["part_time", "Part-time"],
    ["contractor", "Contractor"],
  ],
  payType: [
    ["salaried", "Salaried"],
    ["hourly", "Hourly"],
  ],
} satisfies Record<string, readonly Option[]>;

export type OptionKey = keyof typeof OPT;
export const isOptionKey = (k: string): k is OptionKey => k in OPT;

/** The attributes an admin can change on a profile, in menu order. */
export const ATTR_LABEL = {
  department: "Department",
  title: "Title",
  country: "Country",
  state: "State (US)",
  employmentType: "Employment type",
  payType: "Pay type",
  managerId: "Manager",
} as const;
export type EditableAttr = keyof typeof ATTR_LABEL;

/** Display label for an attribute value; managers are resolved to names with `nameOf`. */
export function optionLabel(key: string, value: unknown, nameOf: (id: string) => string): string {
  if (value === null || value === undefined || value === "") return key === "managerId" ? "No manager" : "none";
  if (key === "managerId") return nameOf(String(value));
  if (isOptionKey(key)) return OPT[key].find(([v]) => v === value)?.[1] ?? String(value);
  return String(value);
}
