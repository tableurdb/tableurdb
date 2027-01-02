/**
 * Dialogs, popovers, menus, and tooltips on React Aria Components
 * (ADR 0012): focus is trapped and restored, Escape and outside clicks
 * close, menus are keyboard-navigable with type-ahead, and every overlay
 * is announced by its role and label.
 */
import { keepKeyboard } from "./kept-keyboard";
import { asksForMenu } from "./menu-key";
import { holdDialog } from "./open-dialogs";
import { useTabStop } from "./scroll-area";
import { useUiText } from "./text";
import { DialogWork, isTypedField } from "./typed";
import { Button } from "./button";
import { GripVertical, X } from "lucide-react";
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  use,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  Button as AriaButton,
  Dialog as AriaDialog,
  DialogTrigger,
  Focusable,
  Header,
  Heading,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Modal,
  ModalOverlay,
  Popover as AriaPopover,
  Pressable,
  Separator,
  SubmenuTrigger,
  Tooltip as AriaTooltip,
  TooltipTrigger,
} from "react-aria-components";
import { cn } from "./cn";

const surface =
  "z-menu rounded-sm border border-border bg-card text-foreground shadow-lg outline-none";

const menuItem =
  "flex cursor-default select-none items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[disabled]:opacity-50 data-[focused]:bg-marked";

/** A dialog that keeps the keyboard when what it was on goes away. */
function KeptDialog(props: ComponentProps<typeof AriaDialog>) {
  const dialog = useRef<HTMLElement>(null);
  useEffect(
    () => (dialog.current ? keepKeyboard(dialog.current) : undefined),
    [],
  );
  return <AriaDialog {...props} ref={dialog} />;
}

type Align = "start" | "center" | "end";

function placement(align: Align) {
  return align === "end"
    ? ("bottom end" as const)
    : align === "center"
      ? ("bottom" as const)
      : ("bottom start" as const);
}

/**
 * A trigger given as a child: a button, or a component that passes its
 * props and `ref` on to one (React 19 hands `ref` over like any prop).
 */
type TriggerChild = Parameters<typeof Pressable>[0]["children"];
type FocusableChild = Parameters<typeof Focusable>[0]["children"];

/** The text of a node, for menu type-ahead when an item holds an icon. */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node))
    return textOf(node.props.children);
  return "";
}

/* ------------------------------------------------------------------ */
/* Dialog                                                              */
/* ------------------------------------------------------------------ */

const DialogState = createContext<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
} | null>(null);

const WorkOfDialog = createContext<DialogWork | null>(null);

/**
 * Drawn in a dialog whose draft is more than its text fields, such as
 * choices or a formula: while it is `changed`, the dialog is kept, or asks
 * before it goes, as it does for what is typed in it.
 */
export function DialogDraft(props: { changed: boolean }) {
  const work = use(WorkOfDialog);
  const { changed } = props;
  useEffect(() => (changed ? work?.hold() : undefined), [work, changed]);
  return null;
}

/** A modal dialog, open while `open` is true. */
export function Dialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <DialogState value={{ open: props.open, onOpenChange: props.onOpenChange }}>
      {props.children}
    </DialogState>
  );
}

/**
 * A dialog's body. What overflows with nothing in it to focus takes Tab
 * itself, so that the arrows can read it to its end (WCAG 2.1.1). In a low
 * window the dialog scrolls whole: a long explanation would leave the body,
 * and the buttons in it, no height to scroll in (WCAG 1.4.10).
 */
function DialogBody(props: {
  label: ReactNode;
  onFocus: (target: EventTarget) => void;
  onBlur: (target: EventTarget) => void;
  children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const tabStop = useTabStop(body, content);
  return (
    <div
      ref={body}
      className="overflow-y-auto px-5 py-4 low:overflow-visible focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      {...(tabStop
        ? {
            tabIndex: 0,
            role: "group",
            ...(typeof props.label === "string"
              ? { "aria-label": props.label }
              : {}),
          }
        : {})}
    >
      <div
        ref={content}
        onFocusCapture={(event) => {
          props.onFocus(event.target);
        }}
        onBlurCapture={(event) => {
          props.onBlur(event.target);
        }}
      >
        {props.children}
      </div>
    </div>
  );
}

/**
 * Where a phone's screen is too small for a dialog in a frame, one that
 * holds a long form covers it, as the record panel does (`fullOnPhone`).
 */
const FULL_ON_PHONE =
  "max-md:inset-0 max-md:h-full max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:rounded-none max-md:border-0";

type TextElement = HTMLInputElement | HTMLTextAreaElement;

/** The field someone came to or left, where its text could be lost. */
function typedIn(target: EventTarget): TextElement | undefined {
  // A text area may suggest people to name: what is written there is work.
  if (target instanceof HTMLTextAreaElement) return target;
  if (!(target instanceof HTMLInputElement)) return undefined;
  const role = target.getAttribute("role");
  const searches =
    role === "combobox" ||
    role === "searchbox" ||
    target.hasAttribute("aria-autocomplete");
  return isTypedField(target.type, searches) ? target : undefined;
}

/**
 * The dialog's frame. Its content mounts on open and unmounts on close.
 * While a field holds what was typed and not sent, or a `DialogDraft` says
 * that something was changed, a click beside the dialog leaves it open, and
 * Escape or its cross ask first. `disposable` is for one whose text is no
 * work to lose, such as a name to confirm; `savedAsLeft` for one that saves
 * each field when the person leaves it.
 */
export function DialogContent({
  className,
  children,
  title,
  description,
  wide,
  fullOnPhone,
  disposable,
  savedAsLeft,
}: {
  className?: string;
  children?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  wide?: boolean;
  fullOnPhone?: boolean;
  disposable?: boolean;
  savedAsLeft?: boolean;
}) {
  const state = use(DialogState);
  const text = useUiText();
  const descriptionId = useId();
  const [work] = useState(() => new DialogWork());
  const [asking, setAsking] = useState(false);
  const open = state?.open === true;
  useEffect(() => (open ? holdDialog() : undefined), [open]);
  if (!state) throw new Error("DialogContent must be inside a Dialog");
  const holds = () => !disposable && work.held();
  return (
    <>
      <ModalOverlay
        isOpen={state.open}
        onOpenChange={(open) => {
          if (!open && holds()) setAsking(true);
          else state.onOpenChange(open);
        }}
        isDismissable
        shouldCloseOnInteractOutside={() => !holds()}
        // Pressed beside a dialog that stays, the mouse takes no focus from
        // the field: Escape would no longer reach the dialog.
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) event.preventDefault();
        }}
        className="fixed inset-0 z-dialog bg-black/40"
      >
        <Modal
          className={cn(
            surface,
            "fixed top-[8vh] left-1/2 flex max-h-[84vh] w-[calc(100vw-2rem)] -translate-x-1/2 flex-col",
            wide ? "max-w-3xl" : "max-w-lg",
            fullOnPhone && FULL_ON_PHONE,
            className,
          )}
        >
          <KeptDialog
            className="flex min-h-0 flex-1 flex-col outline-none low:overflow-y-auto"
            aria-describedby={description ? descriptionId : undefined}
          >
            <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
              <div className="flex flex-col gap-1">
                <Heading slot="title" className="text-base font-semibold">
                  {title}
                </Heading>
                {description ? (
                  <p
                    id={descriptionId}
                    className="text-sm text-muted-foreground"
                  >
                    {description}
                  </p>
                ) : null}
              </div>
              <AriaButton
                slot="close"
                className="rounded p-1 text-muted-foreground hover:bg-muted data-[focus-visible]:outline-2 data-[focus-visible]:outline-ring"
                aria-label={text.close}
              >
                <X className="h-4 w-4" aria-hidden />
              </AriaButton>
            </div>
            <DialogBody
              label={title}
              onFocus={(target) => {
                const field = typedIn(target);
                if (field) work.meet(field);
              }}
              onBlur={(target) => {
                const field = savedAsLeft && typedIn(target);
                if (field) work.settle(field);
              }}
            >
              <WorkOfDialog value={work}>{children}</WorkOfDialog>
            </DialogBody>
          </KeptDialog>
        </Modal>
      </ModalOverlay>
      <DiscardQuestion
        open={asking}
        onKeep={() => {
          setAsking(false);
        }}
        onDiscard={() => {
          setAsking(false);
          state.onOpenChange(false);
        }}
      />
    </>
  );
}

/** Asked over a dialog left with text in it: Escape again keeps the text. */
function DiscardQuestion(props: {
  open: boolean;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  const text = useUiText();
  return (
    <ModalOverlay
      isOpen={props.open}
      onOpenChange={(open) => {
        if (!open) props.onKeep();
      }}
      className="fixed inset-0 z-dialog bg-black/40"
    >
      <Modal
        className={cn(
          surface,
          "fixed top-[20vh] left-1/2 w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2",
        )}
      >
        <AriaDialog role="alertdialog" className="px-5 py-4 outline-none">
          <Heading slot="title" className="text-base font-semibold">
            {text.discardAsk}
          </Heading>
          <DialogFooter>
            <Button
              variant="outline"
              autoFocus // NOSONAR: the answer that loses nothing comes first
              onClick={props.onKeep}
            >
              {text.keepEditing}
            </Button>
            <Button variant="danger" onClick={props.onDiscard}>
              {text.discard}
            </Button>
          </DialogFooter>
        </AriaDialog>
      </Modal>
    </ModalOverlay>
  );
}

/**
 * A panel that covers the whole page, as a narrow screen shows one: focus
 * moves in and back, the page under it is inert, and Escape closes it.
 * The panel draws its own header and its own way to close.
 */
export function Sheet({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => !open && onClose()}
      className="fixed inset-0 z-dialog"
    >
      <Modal className="h-full w-full">
        <KeptDialog
          aria-label={label}
          className="flex h-full flex-col outline-none"
        >
          {children}
        </KeptDialog>
      </Modal>
    </ModalOverlay>
  );
}

export function DialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div className={cn("mt-5 flex justify-end gap-2", className)} {...props} />
  );
}

/* ------------------------------------------------------------------ */
/* Popover                                                             */
/* ------------------------------------------------------------------ */

/** A non-modal dialog next to its trigger. */
export function Popover(props: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <DialogTrigger isOpen={props.open} onOpenChange={props.onOpenChange}>
      {props.children}
    </DialogTrigger>
  );
}

/** The element that opens the popover: a button, given as the child. */
export function PopoverTrigger({ children }: { children: ReactElement }) {
  return <Pressable>{children as TriggerChild}</Pressable>;
}

export function PopoverContent({
  className,
  align = "start",
  children,
  "aria-label": label,
}: {
  className?: string;
  align?: Align;
  children?: ReactNode;
  "aria-label"?: string;
}) {
  return (
    <AriaPopover
      placement={placement(align)}
      offset={4}
      // No wider than the screen, less the margin the popover keeps to
      // its edges: a phone is narrower than some popovers' width.
      className={cn(
        surface,
        "max-h-[70vh] max-w-[calc(100vw-1.5rem)] overflow-y-auto p-3",
        className,
      )}
    >
      <KeptDialog className="outline-none" aria-label={label}>
        {children}
      </KeptDialog>
    </AriaPopover>
  );
}

/**
 * A popover that has no trigger of its own: it opens beside `anchor` as it is
 * drawn, and `onClose` is told that the person leaves it.
 */
export function AnchoredPopover(props: {
  anchor: RefObject<Element | null>;
  onClose: () => void;
  className?: string;
  children: ReactNode;
  "aria-label": string;
}) {
  return (
    <AriaPopover
      triggerRef={props.anchor}
      isOpen
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      placement="bottom start"
      offset={4}
      // What it holds keeps to the height left beside the anchor, and scrolls
      // by itself.
      className={cn(
        surface,
        "flex max-w-[calc(100vw-1.5rem)] flex-col",
        props.className,
      )}
    >
      <KeptDialog
        className="flex min-h-0 flex-col outline-none"
        aria-label={props["aria-label"]}
      >
        {props.children}
      </KeptDialog>
    </AriaPopover>
  );
}

/* ------------------------------------------------------------------ */
/* Menus                                                               */
/* ------------------------------------------------------------------ */

export function DropdownMenu(props: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <MenuTrigger isOpen={props.open} onOpenChange={props.onOpenChange}>
      {props.children}
    </MenuTrigger>
  );
}

/**
 * The button that opens a menu. With `asChild`, the child is that button;
 * otherwise this renders one with the given class and label.
 */
export function DropdownMenuTrigger({
  asChild,
  className,
  style,
  children,
  ref,
  "aria-label": label,
}: {
  asChild?: boolean;
  className?: string;
  style?: React.CSSProperties;
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
  "aria-label"?: string;
}) {
  if (asChild && isValidElement(children)) {
    return <Pressable>{children as TriggerChild}</Pressable>;
  }
  return (
    <AriaButton
      ref={ref}
      className={cn(
        "data-[focus-visible]:outline-2 data-[focus-visible]:outline-ring",
        className,
      )}
      style={style}
      aria-label={label}
    >
      {children}
    </AriaButton>
  );
}

export function DropdownMenuContent({
  className,
  align = "start",
  children,
}: {
  className?: string;
  align?: Align;
  children: ReactNode;
}) {
  return (
    <AriaPopover
      placement={placement(align)}
      offset={4}
      className={cn(surface, "min-w-48 overflow-y-auto p-1", className)}
    >
      <Menu className="max-h-[70vh] outline-none">{children}</Menu>
    </AriaPopover>
  );
}

export function DropdownMenuItem({
  className,
  danger,
  disabled,
  onSelect,
  textValue,
  children,
}: {
  className?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect?: () => void;
  /** What type-ahead matches; the item's text by default. */
  textValue?: string;
  children: ReactNode;
}) {
  return (
    <MenuItem
      onAction={onSelect}
      isDisabled={disabled}
      textValue={textValue ?? textOf(children)}
      className={cn(menuItem, danger && "text-danger", className)}
    >
      {children}
    </MenuItem>
  );
}

export function DropdownMenuSeparator() {
  return <Separator className="my-1 h-px bg-border" />;
}

/** Items under a heading, such as "Shared views". */
export function DropdownMenuSection({
  title,
  children,
}: {
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <MenuSection>
      <Header className="truncate px-2 py-1 text-xs font-medium text-muted-foreground">
        {title}
      </Header>
      {children}
    </MenuSection>
  );
}

/** An item that opens a nested menu: its trigger, then its content. */
export function DropdownMenuSub({ children }: { children: ReactNode }) {
  const [trigger, content] = Children.toArray(children);
  if (!isValidElement(trigger) || !isValidElement(content)) {
    throw new Error("DropdownMenuSub takes a trigger and a content");
  }
  return (
    <SubmenuTrigger>
      {trigger}
      {content}
    </SubmenuTrigger>
  );
}

export function DropdownMenuSubTrigger({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <MenuItem textValue={textOf(children)} className={cn(menuItem, className)}>
      {children}
    </MenuItem>
  );
}

export function DropdownMenuSubContent({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <AriaPopover offset={-4} className={cn(surface, "min-w-44 p-1", className)}>
      <Menu className="outline-none">{children}</Menu>
    </AriaPopover>
  );
}

/* ------------------------------------------------------------------ */
/* Context menu                                                        */
/* ------------------------------------------------------------------ */

const ContextMenuState = createContext<{
  point: { x: number; y: number } | null;
  openAt: (point: { x: number; y: number }) => void;
  close: () => void;
} | null>(null);

function useContextMenu() {
  const state = use(ContextMenuState);
  if (!state) throw new Error("Context menu parts must be inside ContextMenu");
  return state;
}

/**
 * A menu opened at the pointer by a right click, or at the focused
 * element by the context-menu key or Shift+F10.
 */
export function ContextMenu({ children }: { children: ReactNode }) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  return (
    <ContextMenuState
      value={{
        point,
        openAt: setPoint,
        close: () => setPoint(null),
      }}
    >
      {children}
    </ContextMenuState>
  );
}

export function ContextMenuTrigger({
  children,
}: {
  children: ReactElement<{
    onContextMenu?: (event: ReactMouseEvent<HTMLElement>) => void;
    onKeyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void;
  }>;
}) {
  const { openAt } = useContextMenu();
  const own = children.props.onContextMenu;
  const ownKey = children.props.onKeyDown;
  // Under the focused element, or under the item it names as active: a
  // grid that keeps the keyboard opens the active cell's menu.
  const openUnder = (element: HTMLElement) => {
    const active = element.getAttribute("aria-activedescendant");
    const item = active ? element.ownerDocument.getElementById(active) : null;
    const box = (item ?? element).getBoundingClientRect();
    openAt({ x: box.left, y: box.bottom });
  };
  return cloneElement(children, {
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
      own?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault();
      // From the keyboard, the event has no pointer position.
      if (event.clientX === 0 && event.clientY === 0) {
        openUnder(event.target as HTMLElement);
      } else {
        openAt({ x: event.clientX, y: event.clientY });
      }
    },
    // Shift+F10 opens the menu itself, where a browser would not; the key
    // taken, a browser that would have does not open it a second time.
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
      ownKey?.(event);
      if (event.defaultPrevented || !asksForMenu(event)) return;
      event.preventDefault();
      openUnder(event.target as HTMLElement);
    },
  });
}

type MenuAtProps = {
  className?: string;
  children: ReactNode;
  "aria-label"?: string;
};

/**
 * A menu opened at a point of the window, where a drawing was pressed: closed
 * while there is none.
 */
export function MenuAt({
  point,
  onClose,
  className,
  children,
  "aria-label": label = "Actions",
}: MenuAtProps & {
  point: { x: number; y: number } | null;
  onClose: () => void;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <>
      {/* In the page's body: an ancestor may hold what is fixed. */}
      {createPortal(
        <span
          ref={anchor}
          aria-hidden
          className="pointer-events-none fixed h-0 w-0"
          style={{ left: point?.x ?? 0, top: point?.y ?? 0 }}
        />,
        document.body,
      )}
      <AriaPopover
        triggerRef={anchor}
        isOpen={point !== null}
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        placement="bottom start"
        className={cn(surface, "min-w-48 p-1", className)}
      >
        <Menu
          aria-label={label}
          onClose={onClose}
          className="outline-none"
          autoFocus="first"
        >
          {children}
        </Menu>
      </AriaPopover>
    </>
  );
}

export function ContextMenuContent(props: MenuAtProps) {
  const { point, close } = useContextMenu();
  return <MenuAt {...props} point={point} onClose={close} />;
}

export const ContextMenuItem = DropdownMenuItem;
export const ContextMenuSeparator = DropdownMenuSeparator;

/* ------------------------------------------------------------------ */
/* Tooltip                                                             */
/* ------------------------------------------------------------------ */

/**
 * A label shown on hover and on keyboard focus. The child must be
 * focusable and have a role: a button, a link, or an image with a label.
 */
export function Tooltip({
  content,
  children,
  side = "top",
}: {
  content: ReactNode;
  children: ReactElement;
  side?: "top" | "bottom" | "left" | "right";
}) {
  return (
    <TooltipTrigger delay={300}>
      <Focusable>{children as FocusableChild}</Focusable>
      <AriaTooltip
        placement={side}
        offset={6}
        className="z-menu contrast-edge max-w-xs rounded bg-foreground px-2 py-1 text-xs text-background"
      >
        {content}
      </AriaTooltip>
    </TooltipTrigger>
  );
}

/* ------------------------------------------------------------------ */
/* Drag handle                                                         */
/* ------------------------------------------------------------------ */

/**
 * The keyboard and screen-reader way to drag an item that has other
 * interactions: Enter picks it up, Tab moves between drop targets, Enter
 * drops. Takes the `dragButtonProps` of `useDrag`.
 */
export function DragHandle({
  label,
  className,
  ...buttonProps
}: Omit<React.ComponentProps<typeof AriaButton>, "className" | "children"> & {
  label: string;
  className?: string;
}) {
  return (
    <AriaButton
      {...buttonProps}
      aria-label={label}
      className={cn(
        // A target of 24 px at least (WCAG 2.5.8), even over a card.
        "inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-muted data-[focus-visible]:outline-2 data-[focus-visible]:outline-ring",
        className,
      )}
    >
      <GripVertical className="h-3.5 w-3.5" aria-hidden />
    </AriaButton>
  );
}
