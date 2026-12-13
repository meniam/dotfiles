// Additional Git workflows share the existing sidebar and its controls.
import { div } from "gpui-kit";
import { InputState, h_flex, v_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { setShared } from "herdr";
import { TextField, TextButton, Message, Loading, TEXT } from "../../views/ui.js";
import { Row } from "./ui.js";
import { references, reviewKey, comparison, fileHistory, reviewText } from "../git/review.js";
import { fileStamp, discardCommand } from "../git/patch.js";
import { runs, failedSteps, draftMessage, stagedPatch } from "../git/extras.js";

export function stored(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function saveReview(key, change) {
  if (!key?.startsWith("review.v1.")) throw Error("Invalid review key.");
  const current = stored(key);
  localStorage.setItem(key, JSON.stringify({ ...current, ...change }));
  setShared("myazin-git.review-updated", Date.now());
}

const action = (id, label, onClick, active = false) => TextButton({ id, label, onClick, active, framed: true });
const bar = (...items) => h_flex().flex_none().items_center().gap(4).children(items);
const label = (text) => div().flex_1().min_w(0).truncate().text_size(TEXT.small).child(text);
const kindName = { heads: "Local", remotes: "Remote", tags: "Tag" };

export const toolsMethods = {
  initTools() {
    this.toolInput = InputState.new({ placeholder: "Filter references or type a new name" });
    this.toolInput.on("change", (_, cx) => cx.notify());
    this.toolInput.on("focus", (_, cx) => {
      this.toolFocus = true;
      cx.notify();
    });
    this.toolInput.on("blur", (_, cx) => {
      this.toolFocus = false;
      cx.notify();
    });
  },

  toolRead(title, cx, work, previous = this.tool) {
    const tool = (this.tool = { title, previous, loading: true });
    const { root, on, context } = this;
    this.menuOpen = false;
    this.hostFiles?.showPart("git", cx);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (this.disposed || tool !== this.tool) return;
        if (!root || !this.isCurrent(context)) throw Error("Open a repository first.");
        const data = await work((args) => this.git(args, root, on));
        if (this.tool === tool && this.isCurrent(context)) Object.assign(tool, data);
      } catch (e) {
        tool.error = e.message ?? String(e);
      } finally {
        tool.loading = false;
        cx.notify();
      }
    });
  },

  openRefs(cx, against = null) {
    if (!this.toolInput) return;
    this.toolInput.set_value("");
    const expected = this.snapshot;
    this.toolRead(
      against ? "Choose base" : "Refs",
      cx,
      async (git) => ({ refs: await references(git), against, expected }),
      null,
    );
  },

  openRange(base, branch, cx, whole = false) {
    const key = reviewKey(this.on, this.root, base, branch);
    this.toolRead(
      "Branch review",
      cx,
      async (git) => {
        const range = await comparison(git, base, branch, stored(key).checkpoint, whole);
        return { range, key };
      },
      null,
    );
  },

  openHistory(path, cx, start = "HEAD", count = 100) {
    this.toolRead(
      "File history",
      cx,
      async (git) => ({
        history: await fileHistory(git, path, start, count),
        path,
        count,
      }),
      null,
    );
  },

  openCI(cx) {
    const { repo, snapshot, selectedCommit } = this;
    const hash = (this.tab === "commit" && selectedCommit?.hash) || snapshot?.meta?.head;
    this.toolRead("GitHub Actions", cx, async () => ({ jobs: await runs(repo, hash), repo, hash }), null);
  },

  openWriter(cx) {
    if (this.on) return this.failWrite("Draft", Error("Message generation is local only."));
    this.toolRead("Commit message", cx, async (git) => ({ patch: await stagedPatch(git) }), null);
  },

  generate(tool, provider, cx) {
    const draft = this.message,
      revision = this.messageRevision;
    this.toolRead("Writing message", cx, async (git) => {
      if ((await stagedPatch(git)) !== tool.patch) throw Error("The index changed. Preview the diff again.");
      if (this.disposed || this.tool?.previous !== tool) return {};
      const text = await draftMessage(tool.patch, provider);
      return { text, draft, revision, patchUsed: tool.patch };
    });
  },

  askDiscard(path, cx) {
    const expected = this.snapshot;
    this.toolRead(
      "Discard changes?",
      cx,
      async (git) => {
        const regular = async () => {
          const r = await this.shell('[ -f "$1" ] && [ ! -L "$1" ]', ["./" + path]);
          if (r.code) throw Error("Only regular files can be discarded.");
        };
        await regular();
        const stamp = await fileStamp(git, path);
        return {
          question: "Save staged and unstaged changes to " + path + " in a stash and restore the file?",
          confirm: "Stash and restore",
          execute: (cx) =>
            this.runWrite("Discard", [discardCommand(path)], cx, {
              expected,
              index: true,
              done: "Saved in stash",
              check: async () => {
                await regular();
                if ((await fileStamp(git, path)) !== stamp) throw Error("The file changed. Review it again.");
              },
            }),
        };
      },
      null,
    );
  },

  askRef(tool, op, cx) {
    const r = tool.selected;
    const name = this.toolInput.value().trim();
    const create = op === "branch" || op === "tag";
    const refs = r ? [[r.ref, r.hash]] : [];
    if (create && (!name || name.startsWith("-") || name.includes("..") || /[\s~^:?*\[\\]/.test(name))) {
      tool.warning = "Enter a valid new name in the field.";
      return cx.notify();
    }
    const target = r?.hash ?? tool.expected?.meta?.head;
    if (!target) {
      tool.warning = "Create a commit first.";
      return cx.notify();
    }
    const commands = {
      branch: ["branch", name, target],
      tag: ["tag", name, target],
      switch: r?.kind === "remotes" ? ["switch", "--track", r.ref] : ["switch", "--no-guess", "--", r?.name],
      delete: r?.kind === "tags" ? ["tag", "-d", "--", r.name] : ["branch", "-d", "--", r?.name],
    };
    this.tool = {
      title: "Confirm " + op,
      previous: tool,
      question: "git " + commands[op].join(" "),
      confirm: "Continue",
      execute: (cx) => this.runWrite(op, [commands[op]], cx, { expected: tool.expected, refs, index: true }),
    };
    cx.notify();
  },

  toolList(id, items, render, click) {
    if (!items.length) return Message("Nothing to show.");
    const map = new Map(items.map((item) => [item.key, item]));
    return v_flex()
      .relative()
      .flex_1()
      .min_h(0)
      .child(
        v_virtual_list(
          id,
          items.length,
          26,
          (i) => items[i].key,
          (range) =>
            items
              .slice(range.start, range.end)
              .map((item) => Row({ id: item.key, selected: Boolean(item.selected) }).child(label(render(item)))),
        )
          .flex_1()
          .min_h(0)
          .on_item_click((key, cx) => {
            const item = map.get(key);
            if (item) click(item, cx);
          }),
      )
      .child(Scrollbar.vertical(id).absolute().inset_0());
  },

  renderRefs(body, tool) {
    const query = this.toolInput.value().trim().toLowerCase();
    const refs = tool.refs.filter((r) => r.name.toLowerCase().includes(query) && r.ref !== tool.against);
    const r = tool.selected;
    body.child(TextField({ id: "refs-filter", state: this.toolInput, focused: this.toolFocus }));
    if (tool.against) body.child(Message(`Choose a base for ${tool.against}.`));
    else {
      body.child(
        bar(
          action("new-branch", "New branch…", (cx) => this.askRef(tool, "branch", cx)),
          action("new-tag", "New tag…", (cx) => this.askRef(tool, "tag", cx)),
        ),
      );
      if (r) {
        body.child(Message(r.ref + " · " + r.hash.slice(0, 9)));
        const actions = [action("compare", "Review…", (cx) => this.openRefs(cx, r.ref))];
        if (!r.current && r.kind !== "tags")
          actions.push(action("switch-ref", "Switch…", (cx) => this.askRef(tool, "switch", cx)));
        if (!r.current && r.kind !== "remotes")
          actions.push(action("delete-ref", "Delete…", (cx) => this.askRef(tool, "delete", cx)));
        body.child(bar(...actions));
      }
    }
    if (tool.warning) body.child(Message(tool.warning, true));
    return body.child(
      this.toolList(
        "refs",
        refs.map((ref) => ({ ...ref, key: ref.ref, selected: ref.ref === r?.ref })),
        (item) => (item.current ? "✓ " : "") + kindName[item.kind] + " · " + item.name,
        (item, cx) => {
          if (tool.against) this.openRange(item.ref, tool.against, cx);
          else {
            tool.selected = item;
            tool.warning = null;
            cx.notify();
          }
        },
      ),
    );
  },

  renderRange(body, tool) {
    const { range, key } = tool;
    const { files, fork, from, tip, base, branch, since } = range;
    const data = stored(key);
    const notes = Array.isArray(data.notes) ? data.notes : [];
    body.child(Message(branch + " vs " + base + "\n" + from.slice(0, 8) + " → " + tip.slice(0, 8)));
    if (range.notice) body.child(Message(range.notice));
    body.child(
      bar(
        action("review-all", "Whole branch", (cx) => this.openRange(base, branch, cx, true), !since),
        action("review-since", "Since last review", (cx) => this.openRange(base, branch, cx), since),
      ),
    );
    body.child(
      bar(
        action("review-pin", data.checkpoint?.tip === tip ? "Reviewed ✓" : "Mark reviewed", (cx) => {
          saveReview(key, { checkpoint: { fork, tip } });
          cx.notify();
        }),
        action("review-notes", "Notes · " + notes.length, (cx) => {
          this.tool = { title: "Notes", previous: tool, notes, rangeForNotes: range, key };
          cx.notify();
        }),
      ),
    );
    if (!files.length) return body.child(Message(since ? "No changes since last review." : "No differences."));
    return body.child(
      this.toolList(
        "review-list",
        files.map((f) => ({ ...f, key: f.path })),
        (f) => (data.viewed?.[f.path] === f.signature ? "✓ " : "") + f.status + "  " + f.path + "  +" + f.add + " −" + f.del,
        (file, cx) => this.pick({ ...file, range: { from, tip, key, short: tip.slice(0, 9) } }, "review", cx),
      ),
    );
  },

  renderTool() {
    const tool = this.tool;
    const body = v_flex().flex_1().min_h(0).p(6).gap(6);
    const back = (cx) => {
      this.tool = tool.previous ?? null;
      cx.notify();
    };
    body.child(bar(action("tool-back", "Back", back), label(tool.title)));
    if (tool.loading) return body.child(Loading("tool-loading", "Loading"));
    if (tool.error) return body.child(Message(tool.error, true));
    if (tool.question)
      return body.child(Message(tool.question)).child(
        bar(
          action("tool-cancel", "Cancel", back),
          action("tool-confirm", tool.confirm, (cx) => {
            if (this.tool !== tool) return;
            this.tool = null;
            this.setTab("changes", cx);
            tool.execute(cx);
          }),
        ),
      );
    if (tool.refs) return this.renderRefs(body, tool);
    if (tool.range) return this.renderRange(body, tool);
    if (tool.history) {
      body.child(Message(tool.path));
      body.child(
        this.toolList(
          "file-history",
          tool.history.steps.map((step) => ({ ...step, key: step.hash })),
          (step) => step.status + "  " + step.short + "  " + step.subject + " · " + step.author,
          (step, cx) => this.pick({ path: step.path, status: step.status, range: step }, "history", cx),
        ),
      );
      if (tool.history.more)
        body.child(
          action("older", "Load older commits", (cx) => this.openHistory(tool.path, cx, tool.history.tip, tool.count + 100)),
        );
      return body;
    }
    if (tool.jobs)
      return body.child(Message(tool.hash.slice(0, 10))).child(
        this.toolList(
          "ci-runs",
          tool.jobs.map((job) => ({ ...job, key: String(job.databaseId) })),
          (job) => (job.conclusion || job.status) + " · " + job.name,
          (job, cx) => this.toolRead(job.name, cx, async () => ({ text: await failedSteps(tool.repo, job.databaseId) })),
        ),
      );
    if (tool.notes) {
      const lines = v_flex().id("review-notes-list").flex_1().min_h(0).overflow_y_scrollbar().gap(6);
      for (const [i, n] of tool.notes.entries()) {
        lines.child(Message(reviewText(tool.rangeForNotes, [n]).split("\n\n").slice(1).join("\n\n")));
        lines.child(
          action("remove-note-" + i, "Delete note", (cx) => {
            const next = (stored(tool.key).notes ?? []).filter((item) => item.id !== n.id);
            saveReview(tool.key, { notes: next });
            tool.notes = next;
            cx.notify();
          }),
        );
      }
      return body
        .child(
          action("copy-notes", "Copy review notes", (cx) => cx.write_to_clipboard(reviewText(tool.rangeForNotes, tool.notes))),
        )
        .child(lines);
    }
    if (tool.patch) {
      body.child(Message("Send this staged diff to the selected CLI to draft a message. Check it for secrets first."));
      body.child(
        bar(
          action("write-codex", "Send to Codex", (cx) => this.generate(tool, "codex", cx)),
          action("write-claude", "Send to Claude", (cx) => this.generate(tool, "claude", cx)),
        ),
      );
    }
    if (tool.patchUsed)
      body.child(
        action("insert-draft", "Use message", (cx) => {
          this.toolRead("Updating message", cx, async (git) => {
            if (
              (await stagedPatch(git)) !== tool.patchUsed ||
              this.message !== tool.draft ||
              this.messageRevision !== tool.revision
            )
              throw Error("The draft or index changed.");
            if (this.tool?.previous === tool) {
              this.input.set_value(tool.text);
              this.message = tool.text;
              this.tool = null;
              this.setTab("changes", cx);
            }
            return {};
          });
        }),
      );
    if (tool.text) body.child(action("copy-output", "Copy", (cx) => cx.write_to_clipboard(tool.text)));
    return body.child(
      v_flex()
        .id("tool-output")
        .flex_1()
        .min_h(0)
        .overflow_y_scrollbar()
        .child(
          div()
            .text_size(TEXT.small)
            .whitespace_normal()
            .child(tool.patch ?? tool.text ?? ""),
        ),
    );
  },
};
