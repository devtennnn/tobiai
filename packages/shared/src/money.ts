export type Currency = "USD" | "KHR";
/** USD is stored in cents, KHR in whole riel. */
export function formatMoney(minor: number, currency: Currency): string {
  if (currency === "KHR") return `${minor.toLocaleString("en-US")}៛`;
  const value = minor / 100;
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: minor % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}
export function parseMoney(input: string, currency: Currency): number | null {
  const s = input.replace(/[,\s$៛]/g, "");
  if (!(currency === "USD" ? /^\d{1,9}(\.\d{1,2})?$/ : /^\d{1,12}$/).test(s)) return null;
  return currency === "USD" ? Math.round(Number(s) * 100) : Number(s);
}
