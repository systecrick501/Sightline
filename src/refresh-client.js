export const REFRESH_SCRIPT = `(function () {
  var tenantSelect = document.querySelector("form.tenant-select select");
  if (tenantSelect && tenantSelect.form) {
    tenantSelect.addEventListener("change", function () {
      if (typeof tenantSelect.form.requestSubmit === "function") tenantSelect.form.requestSubmit();
      else tenantSelect.form.submit();
    });
  }
  var meta = document.querySelector('meta[name="sightline-version"]');
  var pageVersion = meta && meta.getAttribute("content");
  if (!pageVersion) return;
  var shown = false;
  function showPrompt() {
    if (shown || document.getElementById("refresh-prompt")) return;
    shown = true;
    var banner = document.createElement("p");
    banner.id = "refresh-prompt";
    banner.className = "refresh-prompt";
    banner.setAttribute("role", "status");
    var link = document.createElement("a");
    link.href = window.location.pathname + window.location.search;
    link.textContent = "Refresh";
    banner.appendChild(document.createTextNode("Sightline was updated. "));
    banner.appendChild(link);
    banner.appendChild(document.createTextNode(" this page to load the new version. This page will not reload on its own."));
    var main = document.querySelector("main");
    if (main) main.insertBefore(banner, main.firstChild);
    else document.body.appendChild(banner);
  }
  function check() {
    fetch("/version", { cache: "no-store", headers: { accept: "application/json" } })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (body) {
        var serverVersion = body && body.version;
        if (!pageVersion || !serverVersion || serverVersion === pageVersion) return;
        showPrompt();
      })
      .catch(function () {});
  }
  check();
  setInterval(check, 4000);
})();
`;
