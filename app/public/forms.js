// forms.js — insert mode, the add/edit form, image queue, form wiring.
function openInsert(it) {
  state.insert = { id: it.id, title: it.title, tags: it.tags || "", initialBody: it.body || "" };
  render();
}

async function closeInsert(save) {
  const ins = state.insert;
  const body = $("ins-body").value;
  state.insert = null;
  render();
  if (save && ins) {
    const cur = state.data.notes.find(n => n.id === ins.id);
    if (!cur) return;
    if (typeof window.histAppend === "function") window.histAppend(ins.id, body);   // undo history
    await api(`/api/notes/${ins.id}`, { method: "PUT", body: { title: cur.title, body, tags: cur.tags } });
    await reload();
    if (state.note) { const upd = state.data.notes.find(n => n.id === state.note.id); if (upd) state.note = { kind: "note", ...upd }; }
    flash("note saved");
  }
}

// ---- add/edit form (a = add, e = edit) ----
function openForm(item) {
  const kind = item ? item.kind
    : state.view === "tags" && !state.tag ? "tag"
    : state.view === "notes" || (state.view === "tags" && !!state.tag) ? "note"
    : state.view === "reading" || state.view === "archive" ? "read"
    : "link";
  const archived = item ? !!item.archived : state.view === "archive";
  state.form = {
    kind,
    editId: item ? item.id : null,
    editName: item && item.kind === "tag" ? item.name : null,   // folder rename: original name
    favorite: item ? !!item.favorite : state.view === "links",
    archived,   // read items: target the archive instead of the reading list
    queue: [],
  };
  $("f-title").textContent = item
    ? kind === "tag" ? "rename tag"
    : `edit ${kind === "read" ? (archived ? "archived item" : "reading item") : kind}`
    : kind === "note" ? "new note" : kind === "tag" ? "new tag" : kind === "read" ? (archived ? "add to archive" : "add to reading") : "add link";
  $("f-fields").innerHTML = kind === "note"
    ? `<label>title</label><input id="f-0" value="${esc(item ? item.title : "")}">
       <label>body</label><textarea id="f-1">${esc(item ? item.body : "")}</textarea>
       <label>tags (comma separated)</label><input id="f-3" value="${esc(item ? item.tags : (state.view === "tags" && state.tag && state.tag.toLowerCase() !== "untagged" ? state.tag : ""))}">
       <label>images</label>
       <div id="f-imgs">${item && item.images ? item.images.map(im => `<span class="fimg" data-id="${im.id}"><img src="/api/img/${im.id}"><button type="button" data-del="${im.id}">✕</button></span>`).join("") : ""}</div>
       <div id="dropzone">drop images or image links here  png/jpg/gif/webp  max 5MB<button type="button" id="f-addimg">+ add image</button></div>
       <input id="f-img" type="file" accept="image/*" multiple hidden>
       <div id="f-queue"></div>`
    : kind === "read"
    ? `<label>url</label><input id="f-0" value="${esc(item ? item.url : "")}" placeholder="https://…">` +
      (item ? `<label>title</label><input id="f-1" value="${esc(item.title)}">` : "")
    : kind === "tag"
    ? `<label>name</label><input id="f-0" value="${esc(item ? item.name : "")}">`
    : `<label>name</label><input id="f-0" value="${esc(item ? item.name : "")}">
       <label>url</label><input id="f-1" value="${esc(item ? item.url : "")}" placeholder="https://…">
       <label>description</label><textarea id="f-2">${esc(item ? item.description : "")}</textarea>`;
  render();
  document.querySelectorAll("#f-fields [data-del]").forEach(b =>
    b.onclick = async () => { await api(`/api/note-images/${b.dataset.del}`, { method: "DELETE" }); b.closest(".fimg").remove(); });
  const dz = $("dropzone"), inp = $("f-img");
  if (dz && inp && kind === "note") {
    $("f-addimg").onclick = () => inp.click();
    inp.onchange = () => { addFiles(inp.files); inp.value = ""; };
    dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
    dz.addEventListener("dragleave", () => dz.classList.remove("over"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault(); dz.classList.remove("over");
      // dragged link (e.g. an image URL) instead of a file
      const link = (e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain") || "").trim();
      if (!e.dataTransfer.files.length && /^https?:\/\//i.test(link)) {
        state.form.queue.push({ url: link });
        renderQueue();
        return;
      }
      addFiles(e.dataTransfer.files);
    });
    renderQueue();
  }
  $("f-0").focus();
}

function addFiles(fileList) {
  if (!state.form) return;
  for (const file of fileList) {
    if (!file.type.startsWith("image/")) { flash("skipped (not an image): " + file.name); continue; }
    if (file.size > 5 * 1024 * 1024) { flash("skipped (max 5MB): " + file.name); continue; }
    state.form.queue.push(file);
  }
  renderQueue();
}

function renderQueue() {
  const q = $("f-queue");
  if (!q || !state.form) return;
  q.innerHTML = state.form.queue.map((file, i) => {
    const src = file.url ? file.url : URL.createObjectURL(file);
    const label = file.url ? file.url : file.name;
    return `<span class="fimg"><img src="${esc(src)}"><button type="button" data-q="${i}">✕</button><span class="qname">${esc(label)}</span></span>`;
  }).join("");
  q.querySelectorAll("[data-q]").forEach(b =>
    b.onclick = () => { state.form.queue.splice(+b.dataset.q, 1); renderQueue(); });
}

async function saveForm() {
  const f = state.form;
  if (!f) return;
  if (f.kind === "tag") {
    const name = $("f-0").value.trim();
    if (!name) return flash("name required");
    if (f.editName) await api(`/api/tags/${encodeURIComponent(f.editName)}`, { method: "PUT", body: { name } });
    else await api("/api/tags", { method: "POST", body: { name } });
    flash(f.editName ? "tag renamed" : "tag created");
  } else if (f.kind === "read") {
    const url = $("f-0").value.trim();
    if (!url) return flash("url required");
    if (f.editId) {
      const body = { url };
      if ($("f-1")) body.title = $("f-1").value.trim();
      await api(f.archived ? `/api/archive/${f.editId}` : `/api/reading/${f.editId}`, { method: "PUT", body });
      flash(f.archived ? "archived item updated" : "reading item updated");
    } else {
      await api(f.archived ? "/api/archive" : "/api/reading", { method: "POST", body: { url } });
      flash(f.archived ? "added to archive" : "added to reading (30d)");
    }
  } else if (f.kind === "note") {
    const title = $("f-0").value.trim();
    if (!title) return flash("title required");
    const body = $("f-1").value;
    const tags = $("f-3") ? $("f-3").value : "";
    let noteId = f.editId;
    if (f.editId) {
      if (typeof window.histAppend === "function") window.histAppend(f.editId, body);   // undo history
      await api(`/api/notes/${f.editId}`, { method: "PUT", body: { title, body, tags } });
    }
    else { const r = await api("/api/notes", { method: "POST", body: { title, body, tags } }); noteId = r.id; }
    let uploaded = 0;
    for (const file of (f.queue || [])) {
      let r;
      if (file.url) {
        r = await fetch(`/api/notes/${noteId}/images/from-url`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: file.url }),
        });
      } else {
        const fd = new FormData();
        fd.append("file", file);
        r = await fetch(`/api/notes/${noteId}/images`, { method: "POST", body: fd });
      }
      if (r.ok) uploaded++;
      else flash("failed: " + (file.url || file.name));
    }
    flash(f.editId ? "note updated" : "note saved" + (uploaded ? ` + ${uploaded} image(s)` : ""));
  } else {
    const name = $("f-0").value.trim(), url = $("f-1").value.trim();
    if (!name || !url) return flash("name + url required");
    const body = { name, url, description: $("f-2").value, favorite: f.favorite };
    if (f.editId) { await api(`/api/links/${f.editId}`, { method: "PUT", body }); flash("link updated"); }
    else { await api("/api/links", { method: "POST", body }); flash("link added"); }
  }
  state.form = null;
  await reload();
  if (state.note) {
    const upd = state.data.notes.find(n => n.id === state.note.id);
    if (upd) state.note = { kind: "note", ...upd }; else { state.note = null; if (state.stack.length) state.stack.pop(); }
  }
  render();
}

async function reload() {
  state.data = await api("/api/data");
  render();
}

["dragover", "drop"].forEach(ev => document.addEventListener(ev, (e) => { if (state.form) e.preventDefault(); }));
$("f-save").onclick = saveForm;
$("f-close").addEventListener("click", () => { if (state.form) { state.form = null; render(); } });   // the "esc to close" hint closes like esc
$("form").addEventListener("click", (e) => {
  if (e.target === $("form")) { state.form = null; render(); }   // clicked the backdrop, not the card: close like esc
});
