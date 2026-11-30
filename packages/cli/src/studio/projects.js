// FrankFrames — proprietário. Ver LICENSE na raiz.
export function setupProjectsPanel() {
  const get = id => document.getElementById(id);
  const dialog = get("projectsDialog");
  const status = get("projectsStatus");
  const list = get("projectRecentList");
  const session = get("projectSessionLink");
  let busy = false;

  async function json(url, body) {
    const response = await fetch(url, body === undefined ? { cache: "no-store" } : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "Falha ao acessar projetos.");
    return data;
  }

  async function updateRecent() {
    const data = await json("/api/projects");
    list.replaceChildren();
    for (const project of data.recent) {
      const row = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = project.entry;
      row.append(name);
      if (project.available && project.entry !== data.current) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "tool-button";
        button.textContent = "Abrir";
        button.addEventListener("click", () => open("/api/projects/open", { path: project.entry }));
        row.append(button);
      } else {
        const state = document.createElement("small");
        state.textContent = project.available ? "Atual" : "Arquivo movido ou ausente";
        row.append(state);
      }
      list.append(row);
    }
  }

  async function run(work) {
    if (busy) return;
    busy = true;
    status.textContent = "";
    get("projectCreate").disabled = get("projectOpen").disabled = true;
    try { await work(); }
    catch (error) { status.textContent = error.message; }
    finally {
      busy = false;
      get("projectCreate").disabled = get("projectOpen").disabled = false;
    }
  }

  function open(route, body) {
    return run(async () => {
      session.hidden = true;
      const data = await json(route, body);
      session.href = data.url;
      session.hidden = false;
      status.textContent = data.entry;
      await updateRecent();
      session.focus();
    });
  }

  get("projectsButton").addEventListener("click", () => {
    if (!dialog.open) dialog.show();
    void run(updateRecent);
  });
  get("projectsClose").addEventListener("click", () => dialog.close());
  get("projectCreateForm").addEventListener("submit", event => {
    event.preventDefault();
    void open("/api/projects/create", { path: get("projectCreatePath").value, format: get("projectFormat").value });
  });
  get("projectOpenForm").addEventListener("submit", event => {
    event.preventDefault();
    void open("/api/projects/open", { path: get("projectOpenPath").value });
  });
}
