// Bridge form. It previews a transfer; sending one is not implemented yet.
// Networks never change sides. Only the direction does.
const DAILY_LIMIT = 10_000n; // whole tokens, same as DAILY_LIMIT in attester/src/testnet.ts

// What each side shows: [role, what happens to its token]
const directions = {
  out: { sepolia: ["From", "Locked"], qms: ["To", "Minted"] },
  back: { sepolia: ["To", "Unlocked"], qms: ["From", "Burned"] },
};

const $ = (id) => document.getElementById(id);
const form = $("bridge");
const inputs = [$("amount-sepolia"), $("amount-qms")];

function showDirection() {
  for (const [side, [role, outcome]] of Object.entries(directions[form.dataset.direction])) {
    $(`role-${side}`).textContent = role;
    $(`outcome-${side}`).textContent = outcome;
  }
}

let amount = "";
// The rate is 1:1, so both sides always hold the same amount and either can be edited.
function setAmount(typed) {
  const value = typed.trim().replace(",", ".");
  // Tokens have 18 decimals. Anything that is not a number is rejected as typed.
  if (/^\d*\.?\d{0,18}$/.test(value)) amount = value;
  const [whole, fraction = ""] = amount.split(".");
  const units = BigInt(whole || 0);
  const over = units > DAILY_LIMIT || (units === DAILY_LIMIT && /[1-9]/.test(fraction));
  $("limit").classList.toggle("over", over);
  for (const input of inputs) {
    if (input.value !== amount) input.value = amount;
    input.setAttribute("aria-invalid", over);
  }
}

for (const input of inputs) input.addEventListener("input", () => setAmount(input.value));
$("reverse").addEventListener("click", () => {
  form.dataset.direction = form.dataset.direction === "out" ? "back" : "out";
  showDirection();
});
form.addEventListener("submit", (event) => event.preventDefault());

showDirection();
setAmount(inputs[0].value); // browsers may restore a typed amount after a reload
