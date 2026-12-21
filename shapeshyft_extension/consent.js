const id = location.hash.slice(1);
const reply = await chrome.runtime.sendMessage({ type: "consentInfo", id });
document.getElementById("origin").textContent =
  reply?.value?.origin ?? "This request has expired.";
if (reply?.value?.origin) {
  for (const name of ["allow", "deny"]) {
    const button = document.getElementById(name);
    button.disabled = false;
    button.addEventListener(
      "click",
      async () => {
        await chrome.runtime.sendMessage({
          type: "consent",
          id,
          allow: name === "allow",
        });
        window.close();
      },
      { once: true }
    );
  }
}
