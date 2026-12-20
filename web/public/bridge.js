// Bridge form. It previews a transfer; connecting a wallet and sending are not implemented yet.
// Networks never change sides. Only the direction does.
// Sepolia's own coin is the only open asset. It is written the way MetaMask writes it, so that
// nobody takes it for real ETH. QMS is in the asset list but disabled.
const DAILY_LIMIT = 5n; // whole tokens, same as for ETH in attester/src/assets.ts
const tokens = { sepolia: "SepoliaETH", qms: "qETH" };

const $ = (id) => document.getElementById(id);
const form = $("bridge");
const input = $("amount");
const note = $("note");
let amount = "";

function render() {
  const [from, to] = form.dataset.direction === "out" ? ["sepolia", "qms"] : ["qms", "sepolia"];
  $(`role-${from}`).textContent = "From";
  $(`role-${to}`).textContent = "To";
  $("unit").textContent = tokens[from];

  const [whole, fraction = ""] = amount.split(".");
  const units = BigInt(whole || 0);
  const decimals = fraction.replace(/0+$/, "");
  const over = units > DAILY_LIMIT || (units === DAILY_LIMIT && decimals !== "");
  const empty = units === 0n && decimals === "";
  // The limit is mentioned only when it matters.
  if (over) note.textContent = `The daily limit is ${DAILY_LIMIT} ${tokens[from]}`;
  else if (empty) note.textContent = `1 ${tokens[from]} = 1 ${tokens[to]}`;
  else note.textContent = `You receive ${units}${decimals && `.${decimals}`} ${tokens[to]}`;
  note.classList.toggle("error", over);
  input.setAttribute("aria-invalid", over);
}

function readAmount() {
  const value = input.value.trim().replace(",", ".");
  // Tokens have 18 decimals. Anything that is not a number is rejected as typed.
  if (/^\d*\.?\d{0,18}$/.test(value)) amount = value;
  if (input.value !== amount) input.value = amount;
  render();
}

input.addEventListener("input", readAmount);
$("reverse").addEventListener("click", () => {
  form.dataset.direction = form.dataset.direction === "out" ? "back" : "out";
  render();
});

// The asset list. qETH is the only choice for now, so choosing it just closes the list.
const pick = $("pick");
const assets = $("assets");
function openAssets(open) {
  assets.hidden = !open;
  pick.setAttribute("aria-expanded", open);
}
pick.addEventListener("click", () => openAssets(assets.hidden));
assets.querySelector("[aria-current]").addEventListener("click", () => {
  openAssets(false);
  pick.focus();
});
// Clicking elsewhere or tabbing away closes it.
for (const type of ["pointerdown", "focusin"]) {
  document.addEventListener(type, (event) => {
    if (!assets.contains(event.target) && !pick.contains(event.target)) openAssets(false);
  });
}
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || assets.hidden) return;
  openAssets(false);
  pick.focus();
});

form.addEventListener("submit", (event) => event.preventDefault());

readAmount(); // browsers may restore a typed amount after a reload
