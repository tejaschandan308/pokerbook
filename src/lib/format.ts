const currencyFormatter = new Intl.NumberFormat("en-IN", {
  currency: "INR",
  maximumFractionDigits: 0,
  style: "currency",
});

export function formatCurrency(amount: number) {
  return currencyFormatter.format(amount);
}

/** Signed P&L: "+₹1,100", "-₹500", "₹0". */
export function formatPnL(net: number) {
  return net > 0 ? `+${currencyFormatter.format(net)}` : currencyFormatter.format(net);
}

export function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** "Aman", "Aman and Bina", "Aman, Bina and 2 others" */
export function listNames(names: string[], max = 3) {
  if (names.length <= 1) return names.join("");
  if (names.length <= max) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const rest = names.length - (max - 1);
  return `${names.slice(0, max - 1).join(", ")} and ${rest} others`;
}
