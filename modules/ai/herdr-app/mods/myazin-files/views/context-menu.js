// The right-click menu: its own small copy of this mod, in a popup at the pointer.
import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { closeOverlay, props, shared, theme, window } from "herdr";
import { editorId, foundEditors, foundMicro, ownFileManager } from "../actions/outside.js";
import { isMarkdown } from "../files/model.js";
import { revealLabel } from "../files/shell.js";
import { agentName } from "../actions/agents.js";
import { Icon, TEXT } from "./ui.js";

export const contextMenuMethods = {
  menuItems(target) {
    const local = !target.on;
    // Typora and Micro are for markdown files only.
    const md = !target.dir && isMarkdown(target.path);
    const editors = local ? foundEditors().filter((e) => !e.markdown || md) : [];
    const file = { path: target.path, root: target.root, on: target.on };
    const groups = [];
    if (!target.dir)
      groups.push(Object.assign([
        { id: "open", icon: "file", label: "Open", run: (cx) => this.openFile(file, cx) },
        { id: "open-tab", icon: "external-link", label: "Open in new tab", run: (cx) => this.openInNewTab(file, cx) },
      ], { title: "File" }));
    groups.push(Object.assign([
      ...editors.map((e) => ({
        id: `editor-${editorId(e)}`,
        icon: "code",
        label: `Open in ${e.name}`,
        run: () => this.openInEditor(e, target.path),
      })),
      ...(local && md && foundMicro() ? [{ id: "micro", icon: "code", label: "Open in Micro", run: () => this.openInMicro(target.path, this.menuSpace) }] : []),
      ...(local && !target.dir
        ? [{ id: "default", icon: "external-link", label: "Open in default app", run: () => this.openWithDefault(target.path) }]
        : []),
      ...(local
        ? [{ id: "reveal", icon: "folder", label: revealLabel(window()?.platform, ownFileManager()), run: () => this.reveal(target.path) }]
        : []),
    ], { title: "Open in" }));
    if (!target.dir && target.changed && shared("myazin-files.has-changes"))
      groups.push(Object.assign([{ id: "diff", icon: "diff", label: "Show diff", run: (cx) => this.showDiff(target, cx) }], { title: "Git" }));
    groups.push(Object.assign([
      {
        id: "copy-relative",
        icon: "copy",
        label: "Copy relative path",
        run: (cx) => cx.write_to_clipboard(target.relative),
      },
      { id: "copy-path", icon: "copy", label: "Copy full path", run: (cx) => cx.write_to_clipboard(target.path) },
    ], { title: "Copy" }));
    const running = this.spaceAgents(this.menuSpace);
    groups.push(Object.assign([
      ...running.flatMap((a) => [
        {
          id: `agent-${a.address}`,
          label: `Send to ${agentName(a)}`,
          run: () => this.askForPrompt(target, a.address),
        },
        ...(this.spawnRun(a)
          ? [
              {
                id: `agent-spawn-${a.address}`,
                label: `Send to ${agentName(a)} (spawn)`,
                run: () => this.askForPrompt(target, `spawn:${a.address}`),
              },
            ]
          : []),
      ]),
      ...this.newAgentChoices().map((a) => ({
        id: `agent-${a.address}`,
        label: `Send to ${agentName(a)}`,
        run: () => this.askForPrompt(target, a.address),
      })),
    ], { title: "Agents" }));
    return groups.filter((group) => group.length);
  },

  menuView() {
    const t = theme();
    const target = props()?.target ?? this.menuTarget;
    const view = v_flex()
      .id("files-menu")
      .w_full()
      .max_h(520)
      .overflow_y_scrollbar()
      .p(4)
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(TEXT.tab);
    // Groups with a label and icons, as the menus of the Git half draw them (changes/views/ui.js).
    this.menuItems(target).forEach((group, i) => {
      if (i) view.child(div().h(1).my(4).flex_none().bg(t.border));
      if (group.title)
        view.child(div().px(8).pt(6).pb(3).flex_none().text_size(TEXT.caption).font_medium().text_color(t.dim).child(group.title));
      for (const item of group)
        view.child(
          div()
            .id(`files-menu-${item.id}`)
            .flex_none()
            .h(24)
            .px(8)
            .gap(9)
            .flex()
            .items_center()
            .rounded(7)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => {
              item.run(cx);
              closeOverlay(props()?.overlay);
            })
            .child(Icon(item.icon ?? "bot", 14).text_color(t.muted))
            .child(div().flex_1().min_w(0).truncate().child(item.label)),
        );
    });
    return view;
  },
};
