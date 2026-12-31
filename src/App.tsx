import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import "./App.css";

type Todo = {
  id: string;
  text: string;
  estimatedHours?: number | null;
  completed: boolean;
  createdAt: string;
  parentId?: string | null;
  order?: number;
  tagIds?: string[];
  treeLineColor?: string;
};

type TodoTag = {
  id: string;
  text: string;
  color: string;
};

type TodoNode = Todo & { children: TodoNode[] };

type TodoDialogState =
  | {
      mode: "add";
      parentId: string | null;
      insertRelativeTo?: { todoId: string; position: "before" | "after" };
    }
  | { mode: "edit"; todoId: string };

type MoveTodoDialogState = {
  todoId: string;
  parentId: string | null;
};

type DeleteConfirmationState =
  | {
      kind: "todo";
      todoText: string;
      descendantCount: number;
      todoIds: Set<string>;
    }
  | { kind: "tag"; tagId: string; tagText: string };

type BackupFile = {
  format: "knowledge-base-todos";
  version: 1;
  exportedAt: string;
  todos: Todo[];
  tags?: TodoTag[];
};

const STORAGE_KEY = "knowledge-base-todos";
const SORT_STORAGE_KEY = "knowledge-base-todo-sort";
const TAGS_STORAGE_KEY = "knowledge-base-todo-tags";
const COLLAPSE_STORAGE_KEY = "knowledge-base-todo-collapse";
const SEARCH_STORAGE_KEY = "knowledge-base-todo-search";
const THEME_STORAGE_KEY = "knowledge-base-theme";
const DEFAULT_TREE_LINE_COLOR = "#7b87e8";
const PREVIOUS_DEFAULT_TREE_LINE_COLORS = new Set(["#829b8a", "#7598b2"]);
const METADATA_TODO_TITLES = ["Infos", "Queries", "Done", "Pending"] as const;

type TodoCollapseState = {
  collapsedTodoIds: Set<string>;
  collapseAllActive: boolean;
};

type StoredTodoCollapseState = {
  collapsedTodoIds: string[];
  collapseAllActive: boolean;
};

function isStoredTodoCollapseState(
  value: unknown,
): value is StoredTodoCollapseState {
  if (typeof value !== "object" || value === null) return false;

  const state = value as Partial<StoredTodoCollapseState>;
  return (
    Array.isArray(state.collapsedTodoIds) &&
    state.collapsedTodoIds.every((todoId) => typeof todoId === "string") &&
    typeof state.collapseAllActive === "boolean"
  );
}

function isTodo(value: unknown): value is Todo {
  if (typeof value !== "object" || value === null) return false;

  const todo = value as Partial<Todo>;
  return (
    typeof todo.id === "string" &&
    typeof todo.text === "string" &&
    (todo.estimatedHours === undefined ||
      todo.estimatedHours === null ||
      (typeof todo.estimatedHours === "number" &&
        Number.isFinite(todo.estimatedHours) &&
        todo.estimatedHours > 0)) &&
    typeof todo.completed === "boolean" &&
    typeof todo.createdAt === "string" &&
    (todo.parentId === undefined ||
      todo.parentId === null ||
      typeof todo.parentId === "string") &&
    (todo.order === undefined || typeof todo.order === "number") &&
    (todo.treeLineColor === undefined ||
      (typeof todo.treeLineColor === "string" &&
        /^#[\da-f]{6}$/i.test(todo.treeLineColor))) &&
    (todo.tagIds === undefined ||
      (Array.isArray(todo.tagIds) &&
        todo.tagIds.every((tagId) => typeof tagId === "string")))
  );
}

function isValidTodoCollection(value: unknown): value is Todo[] {
  if (!Array.isArray(value) || !value.every(isTodo)) return false;

  const todosById = new Map<string, Todo>();
  for (const todo of value) {
    if (!todo.id.trim() || !todo.text.trim() || todosById.has(todo.id)) {
      return false;
    }
    todosById.set(todo.id, todo);
  }

  const completedIds = new Set<string>();
  for (const todo of value) {
    const path = new Set<string>();
    let currentId: string | null | undefined = todo.id;
    while (
      currentId &&
      todosById.has(currentId) &&
      !completedIds.has(currentId)
    ) {
      if (path.has(currentId)) return false;
      path.add(currentId);
      const parentId: string | null | undefined =
        todosById.get(currentId)?.parentId;
      if (!parentId || !todosById.has(parentId)) break;
      currentId = parentId;
    }
    for (const id of path) completedIds.add(id);
  }

  return true;
}

function migrateTodoTreeLineColor(todo: Todo): Todo {
  const todoWithoutDescription = { ...todo } as Todo & { description?: string };
  delete todoWithoutDescription.description;
  return PREVIOUS_DEFAULT_TREE_LINE_COLORS.has(
    todoWithoutDescription.treeLineColor?.toLowerCase() ?? "",
  )
    ? { ...todoWithoutDescription, treeLineColor: DEFAULT_TREE_LINE_COLOR }
    : todoWithoutDescription;
}

function migrateTodo(todo: Todo): Todo {
  const migratedTodo = migrateTodoTreeLineColor(todo) as Todo & {
    dueDate?: string;
  };
  delete migratedTodo.dueDate;
  if (migratedTodo.estimatedHours === null) return migratedTodo;
  return typeof migratedTodo.estimatedHours === "number" &&
    Number.isFinite(migratedTodo.estimatedHours) &&
    migratedTodo.estimatedHours > 0
    ? migratedTodo
    : { ...migratedTodo, estimatedHours: 4 };
}

function isTodoTag(value: unknown): value is TodoTag {
  if (typeof value !== "object" || value === null) return false;

  const tag = value as Partial<TodoTag>;
  return (
    typeof tag.id === "string" &&
    typeof tag.text === "string" &&
    typeof tag.color === "string" &&
    /^#[\da-f]{6}$/i.test(tag.color)
  );
}

function buildTodoTree(todos: Todo[]): TodoNode[] {
  const nodes = new Map<string, TodoNode>();
  for (const todo of todos) nodes.set(todo.id, { ...todo, children: [] });

  const roots: TodoNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    if (parent && parent.id !== node.id) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function readTodos(): Todo[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return [];

    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) && parsed.every(isTodo)
      ? parsed.map(migrateTodo)
      : [];
  } catch {
    return [];
  }
}

function readTodoTags(): TodoTag[] {
  try {
    const stored = localStorage.getItem(TAGS_STORAGE_KEY);
    if (!stored) return [];

    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) && parsed.every(isTodoTag) ? parsed : [];
  } catch {
    return [];
  }
}

function readTodoCollapseState(): TodoCollapseState {
  try {
    const stored = localStorage.getItem(COLLAPSE_STORAGE_KEY);
    if (!stored) return { collapsedTodoIds: new Set(), collapseAllActive: false };

    const parsed: unknown = JSON.parse(stored);
    return isStoredTodoCollapseState(parsed)
      ? {
          collapsedTodoIds: new Set(parsed.collapsedTodoIds),
          collapseAllActive: parsed.collapseAllActive,
        }
      : { collapsedTodoIds: new Set(), collapseAllActive: false };
  } catch {
    return { collapsedTodoIds: new Set(), collapseAllActive: false };
  }
}

function readSearchText(): string {
  try {
    return localStorage.getItem(SEARCH_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function makeId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
}

function getTagTextColor(color: string): string {
  const colorValue = Number.parseInt(color.slice(1), 16);
  const red = (colorValue >> 16) & 255;
  const green = (colorValue >> 8) & 255;
  const blue = colorValue & 255;
  const luminance = (0.299 * red + 0.587 * green + 0.114 * blue) / 255;
  return luminance > 0.62 ? "#243c50" : "#ffffff";
}

function TodoTextEditor({
  id,
  value,
  onChange,
  editorRef: providedEditorRef,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  editorRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const internalEditorRef = useRef<HTMLDivElement>(null);
  const editorRef = providedEditorRef ?? internalEditorRef;

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (editor.textContent !== value && document.activeElement !== editor) {
      editor.textContent = value;
    }
  }, [value, editorRef]);

  return (
    <div
      ref={editorRef}
      id={id}
      className="todo-name-input todo-text-editor"
      role="textbox"
      aria-multiline
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      data-placeholder="What would you like to get done?"
      onInput={(event) => {
        const text = event.currentTarget.textContent ?? "";
        onChange(text);
      }}
    />
  );
}

function App() {
  const [todos, setTodos] = useState<Todo[]>(readTodos);
  const [tags, setTags] = useState<TodoTag[]>(readTodoTags);
  const [todoText, setTodoText] = useState("");
  const [estimatedHours, setEstimatedHours] = useState("4");
  const [treeLineColor, setTreeLineColor] = useState(
    DEFAULT_TREE_LINE_COLOR,
  );
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [todoDialog, setTodoDialog] = useState<TodoDialogState | null>(null);
  const [moveTodoDialog, setMoveTodoDialog] =
    useState<MoveTodoDialogState | null>(null);
  const [moveTodoSelections, setMoveTodoSelections] = useState<string[]>([]);
  const [moveTodoSearchByLevel, setMoveTodoSearchByLevel] = useState<string[]>(
    [],
  );
  const [openMoveTodoParentLevel, setOpenMoveTodoParentLevel] = useState<
    number | null
  >(null);
  const [activeMoveTodoParentIndex, setActiveMoveTodoParentIndex] = useState(0);
  const [deleteConfirmation, setDeleteConfirmation] =
    useState<DeleteConfirmationState | null>(null);
  const [isTagDialogOpen, setIsTagDialogOpen] = useState(false);
  const [tagText, setTagText] = useState("");
  const [tagColor, setTagColor] = useState("#536bea");
  const [editingTagId, setEditingTagId] = useState<string | null>(null);
  const [selectedTagFilterIds, setSelectedTagFilterIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [showTodoActions, setShowTodoActions] = useState(false);
  const [isSuperSortMode, setIsSuperSortMode] = useState(false);
  const [todoActionsMenu, setTodoActionsMenu] = useState<{ id: string; left: number; top: number; opensUp: boolean } | null>(null);
  const [todoCollapseState, setTodoCollapseState] = useState(
    readTodoCollapseState,
  );
  const { collapsedTodoIds } = todoCollapseState;
  const isTodoActionColumnVisible = showTodoActions || isSuperSortMode;
  const [isSortMenuOpen, setIsSortMenuOpen] = useState(false);
  const [searchText, setSearchText] = useState(readSearchText);
  const [searchMatchIndex, setSearchMatchIndex] = useState(0);
  const [searchScrollRequest, setSearchScrollRequest] = useState(0);
  const [sortOrder, setSortOrder] = useState(() => {
    try {
      const storedSortOrder = localStorage.getItem(SORT_STORAGE_KEY);
      return storedSortOrder === "due-date" ? "manual" : storedSortOrder || "manual";
    } catch {
      return "manual";
    }
  });
  const [isDarkMode, setIsDarkMode] = useState(() => {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) === "dark";
    } catch {
      return false;
    }
  });
  const [notice, setNotice] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const todoInputRef = useRef<HTMLDivElement>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const deleteCancelButtonRef = useRef<HTMLButtonElement>(null);
  const deleteDialogRef = useRef<HTMLElement>(null);
  const sortMenuRef = useRef<HTMLDivElement>(null);
  const sortButtonRef = useRef<HTMLButtonElement>(null);
  const previousRowPositionsRef = useRef<Map<string, DOMRect> | null>(null);
  const previousTagPositionsRef = useRef<Map<string, DOMRect> | null>(null);
  const pendingSearchScrollRef = useRef(false);
  const pendingTagFilterScrollRef = useRef<string | null>(null);

  useEffect(() => {
    let storageError = "";
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(todos));
    } catch {
      storageError = "Your browser could not save the changes.";
    }
    try {
      localStorage.setItem(TAGS_STORAGE_KEY, JSON.stringify(tags));
    } catch {
      storageError = "Your browser could not save tags.";
    }
    try {
      localStorage.setItem(
        COLLAPSE_STORAGE_KEY,
        JSON.stringify({
          collapsedTodoIds: [...todoCollapseState.collapsedTodoIds],
          collapseAllActive: todoCollapseState.collapseAllActive,
        }),
      );
    } catch {
      storageError = "Your browser could not save the collapse state.";
    }
    if (storageError) {
      setNotice(`${storageError} Check available storage.`);
    }
  }, [todos, tags, todoCollapseState]);

  useEffect(() => {
    try {
      localStorage.setItem(SORT_STORAGE_KEY, sortOrder);
    } catch {
      // Sorting still works for this session when browser storage is unavailable.
    }
  }, [sortOrder]);

  useEffect(() => {
    document.documentElement.dataset.theme = isDarkMode ? "dark" : "light";
  }, [isDarkMode]);

  useEffect(() => {
    if (!deleteConfirmation) return;

    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    deleteCancelButtonRef.current?.focus();

    function handleDialogKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setDeleteConfirmation(null);
        return;
      }

      if (event.key !== "Tab") return;
      const focusableElements =
        deleteDialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
        );
      if (!focusableElements?.length) return;

      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];
      if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
      } else if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    }

    document.addEventListener("keydown", handleDialogKeyDown);
    return () => {
      document.removeEventListener("keydown", handleDialogKeyDown);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [deleteConfirmation]);

  useLayoutEffect(() => {
    const previousPositions = previousRowPositionsRef.current;
    if (!previousPositions) return;

    previousRowPositionsRef.current = null;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const rows = document.querySelectorAll<HTMLElement>("[data-todo-id]");
    for (const row of rows) {
      const id = row.dataset.todoId;
      const previous = id ? previousPositions.get(id) : undefined;
      if (!previous) continue;

      const current = row.getBoundingClientRect();
      const offsetY = previous.top - current.top;
      if (Math.abs(offsetY) < 1) continue;

      row.animate(
        [
          { transform: `translateY(${offsetY}px)` },
          { transform: "translateY(0)" },
        ],
        {
          duration: 1000,
          easing: "cubic-bezier(0.22, 0.75, 0.25, 1)",
        },
      );
    }
  }, [todos]);

  useLayoutEffect(() => {
    const previousPositions = previousTagPositionsRef.current;
    if (!previousPositions) return;

    previousTagPositionsRef.current = null;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const tagRows =
      document.querySelectorAll<HTMLElement>("[data-saved-tag-id]");
    for (const tagRow of tagRows) {
      const id = tagRow.dataset.savedTagId;
      const previous = id ? previousPositions.get(id) : undefined;
      if (!previous) continue;

      const current = tagRow.getBoundingClientRect();
      const offsetY = previous.top - current.top;
      if (Math.abs(offsetY) < 1) continue;

      tagRow.animate(
        [
          { transform: `translateY(${offsetY}px)` },
          { transform: "translateY(0)" },
        ],
        {
          duration: 1000,
          easing: "cubic-bezier(0.22, 0.75, 0.25, 1)",
        },
      );
    }
  }, [tags]);

  useEffect(() => {
    if (
      deleteConfirmation ||
      (!todoDialog && !moveTodoDialog && !isTagDialogOpen)
    )
      return;
    if (todoDialog) todoInputRef.current?.focus();
    if (isTagDialogOpen) tagInputRef.current?.focus();
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (isTagDialogOpen) setIsTagDialogOpen(false);
        else if (moveTodoDialog) setMoveTodoDialog(null);
        else closeTodoDialog();
      }
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [todoDialog, moveTodoDialog, isTagDialogOpen, deleteConfirmation]);

  useEffect(() => {
    if (!todoActionsMenu) return;

    function closeTodoActionsMenu(event: PointerEvent) {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest(".todo-actions-menu")) setTodoActionsMenu(null);
    }
    function closeTodoActionsMenuOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setTodoActionsMenu(null);
    }

    document.addEventListener("pointerdown", closeTodoActionsMenu);
    window.addEventListener("keydown", closeTodoActionsMenuOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeTodoActionsMenu);
      window.removeEventListener("keydown", closeTodoActionsMenuOnEscape);
    };
  }, [todoActionsMenu]);

  useEffect(() => {
    if (!isSortMenuOpen) return;

    function closeOnOutsideClick(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !sortMenuRef.current?.contains(event.target)
      ) {
        setIsSortMenuOpen(false);
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsSortMenuOpen(false);
        sortButtonRef.current?.focus();
      }
    }

    document.addEventListener("pointerdown", closeOnOutsideClick);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [isSortMenuOpen]);

  const normalizedSearch = searchText.trim().toLocaleLowerCase();
  const sortTodos = (first: Todo, second: Todo) => {
    switch (sortOrder) {
      case "oldest":
        return first.createdAt.localeCompare(second.createdAt);
      case "title-asc":
        return first.text.localeCompare(second.text, undefined, {
          sensitivity: "base",
        });
      case "title-desc":
        return second.text.localeCompare(first.text, undefined, {
          sensitivity: "base",
        });
      case "status":
        return Number(first.completed) - Number(second.completed);
      case "manual":
        return (
          (first.order ?? Number.MAX_SAFE_INTEGER) -
          (second.order ?? Number.MAX_SAFE_INTEGER)
        );
      case "newest":
      default:
        return second.createdAt.localeCompare(first.createdAt);
    }
  };
  const todoTree = buildTodoTree(todos);

  function getSortedTree(nodes: TodoNode[]): TodoNode[] {
    return nodes
      .map((node) => ({
        ...node,
        children: getSortedTree(node.children),
      }))
      .sort(sortTodos);
  }

  const sortedTree = getSortedTree(todoTree);
  const tagsById = new Map(tags.map((tag) => [tag.id, tag]));

  function filterTreeByTag(nodes: TodoNode[]): TodoNode[] {
    if (selectedTagFilterIds.size === 0) return nodes;

    return nodes.flatMap((node) => {
      const matchesTag =
        node.tagIds?.some((tagId) => selectedTagFilterIds.has(tagId)) ?? false;
      if (matchesTag) return [node];

      const children = filterTreeByTag(node.children);
      return children.length > 0 ? [{ ...node, children }] : [];
    });
  }

  const visibleTree = filterTreeByTag(sortedTree);

  function getParentTodoIds(nodes: TodoNode[]): string[] {
    return nodes.flatMap((node) => [
      ...(node.children.length > 0 ? [node.id] : []),
      ...getParentTodoIds(node.children),
    ]);
  }
  const parentTodoIds = getParentTodoIds(sortedTree);

  function getMatchingTodoIds(nodes: TodoNode[]): string[] {
    const matchingIds: string[] = [];
    for (const node of nodes) {
      if (node.text.toLocaleLowerCase().includes(normalizedSearch)) {
        matchingIds.push(node.id);
      }
      matchingIds.push(...getMatchingTodoIds(node.children));
    }
    return matchingIds;
  }

  const matchingTodoIds = normalizedSearch
    ? getMatchingTodoIds(visibleTree)
    : [];
  const activeMatchId =
    matchingTodoIds.length > 0
      ? matchingTodoIds[searchMatchIndex % matchingTodoIds.length]
      : null;
  const searchExpandedTodoIds = new Set<string>();
  const todoById = new Map(todos.map((todo) => [todo.id, todo]));
  let matchingTodo = activeMatchId ? todoById.get(activeMatchId) : undefined;
  while (matchingTodo?.parentId) {
    searchExpandedTodoIds.add(matchingTodo.parentId);
    matchingTodo = todoById.get(matchingTodo.parentId);
  }

  function navigateSearchMatch(direction: -1 | 1) {
    if (matchingTodoIds.length === 0) return;
    pendingSearchScrollRef.current = true;
    setSearchScrollRequest((request) => request + 1);
    setSearchMatchIndex(
      (currentIndex) =>
        (currentIndex + direction + matchingTodoIds.length) %
        matchingTodoIds.length,
    );
  }

  useEffect(() => {
    const tagMatchId = pendingTagFilterScrollRef.current;
    if (tagMatchId) {
      pendingTagFilterScrollRef.current = null;
      const matchingTagRow = Array.from(
        document.querySelectorAll<HTMLElement>("[data-todo-id]"),
      ).find((row) => row.dataset.todoId === tagMatchId);
      matchingTagRow?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
        block: "center",
      });
    }

    if (!pendingSearchScrollRef.current) return;
    pendingSearchScrollRef.current = false;
    if (!activeMatchId) return;
    const matchingRow = Array.from(
      document.querySelectorAll<HTMLElement>("[data-todo-id]"),
    ).find((row) => row.dataset.todoId === activeMatchId);
    matchingRow?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
      block: "center",
    });
  }, [
    activeMatchId,
    collapsedTodoIds,
    normalizedSearch,
    searchScrollRequest,
    selectedTagFilterIds,
    todos,
  ]);

  function renderHighlightedText(text: string, todoId: string): ReactNode {
    if (!normalizedSearch) return text;

    const escapedSearch = normalizedSearch.replace(
      /[.*+?^${}()|[\]\\]/g,
      "\\$&",
    );
    const matches = Array.from(text.matchAll(new RegExp(escapedSearch, "giu")));
    if (matches.length === 0) return text;

    const highlightedParts: ReactNode[] = [];
    let cursor = 0;
    for (const [index, match] of matches.entries()) {
      const start = match.index;
      if (start === undefined) continue;
      if (start > cursor) highlightedParts.push(text.slice(cursor, start));
      highlightedParts.push(
        <mark
          className={`search-match${todoId === activeMatchId ? " search-match-current" : ""}`}
          key={index}
        >
          {match[0]}
        </mark>,
      );
      cursor = start + match[0].length;
    }
    if (cursor < text.length) highlightedParts.push(text.slice(cursor));
    return highlightedParts;
  }

  function getSiblingTodos(parentId: string | null | undefined): Todo[] {
    return todos
      .filter((todo) => (todo.parentId ?? null) === (parentId ?? null))
      .sort(sortTodos);
  }

  function openAddDialog(
    parentId: string | null = null,
    insertRelativeTo?: { todoId: string; position: "before" | "after" },
  ) {
    setTodoText("");
    setEstimatedHours("4");
    setTreeLineColor(DEFAULT_TREE_LINE_COLOR);
    setSelectedTagIds([]);
    setTodoDialog({ mode: "add", parentId, insertRelativeTo });
    window.setTimeout(() => todoInputRef.current?.focus(), 0);
  }

  function openEditDialog(todo: Todo) {
    setTodoText(todo.text);
    setEstimatedHours(todo.estimatedHours?.toString() ?? "");
    setTreeLineColor(todo.treeLineColor ?? DEFAULT_TREE_LINE_COLOR);
    setSelectedTagIds(todo.tagIds ?? []);
    setTodoDialog({ mode: "edit", todoId: todo.id });
    window.setTimeout(() => todoInputRef.current?.focus(), 0);
  }

  function closeTodoDialog() {
    setTodoDialog(null);
    setTodoText("");
    setEstimatedHours("4");
    setTreeLineColor(DEFAULT_TREE_LINE_COLOR);
    setSelectedTagIds([]);
  }

  function saveTodo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = todoText.trim();
    if (!text || !todoDialog) return;
    const parsedEstimatedHours =
      estimatedHours.trim() === "" ? null : Number(estimatedHours);
    if (
      parsedEstimatedHours !== null &&
      (!Number.isFinite(parsedEstimatedHours) || parsedEstimatedHours <= 0)
    ) {
      setNotice("Enter an estimated time greater than 0 hours.");
      return;
    }

    if (todoDialog.mode === "edit") {
      setTodos((currentTodos) =>
        currentTodos.map((todo) =>
          todo.id === todoDialog.todoId
            ? {
                ...todo,
                text,
                estimatedHours: parsedEstimatedHours,
                tagIds: selectedTagIds,
                treeLineColor: treeLineColor.toUpperCase(),
              }
            : todo,
        ),
      );
      setNotice("Todo updated.");
    } else {
      const { insertRelativeTo } = todoDialog;
      const anchorTodo = insertRelativeTo
        ? todos.find((todo) => todo.id === insertRelativeTo.todoId)
        : undefined;
      if (
        insertRelativeTo &&
        (!anchorTodo ||
          (anchorTodo.parentId ?? null) !== todoDialog.parentId)
      ) {
        setNotice("Could not find the todo to insert before or after.");
        return;
      }

      const createdAt = new Date();
      const newTodo: Todo = {
        id: makeId(),
        text,
        estimatedHours: parsedEstimatedHours,
        completed: false,
        createdAt: createdAt.toISOString(),
        parentId: todoDialog.parentId,
        tagIds: selectedTagIds,
        treeLineColor: treeLineColor.toUpperCase(),
      };
      if (insertRelativeTo) setSortOrder("manual");
      setTodos((currentTodos) => {
        const siblings = currentTodos.filter(
          (todo) => (todo.parentId ?? null) === todoDialog.parentId,
        ).sort(sortTodos);
        if (insertRelativeTo) {
          const anchorIndex = siblings.findIndex(
            (todo) => todo.id === insertRelativeTo.todoId,
          );
          const insertionIndex =
            anchorIndex + (insertRelativeTo.position === "after" ? 1 : 0);
          const orderedSiblings = [...siblings];
          orderedSiblings.splice(insertionIndex, 0, newTodo);
          const orderById = new Map(
            orderedSiblings.map((todo, index) => [todo.id, index]),
          );
          return [
            ...currentTodos.map((todo) => {
              const order = orderById.get(todo.id);
              return order === undefined ? todo : { ...todo, order };
            }),
            { ...newTodo, order: insertionIndex },
          ];
        }
        const nextOrder =
          Math.max(-1, ...siblings.map((todo) => todo.order ?? -1)) + 1;
        return [...currentTodos, { ...newTodo, order: nextOrder }];
      });
      setNotice(
        insertRelativeTo
          ? `Todo added ${insertRelativeTo.position} "${anchorTodo?.text}".`
          : todoDialog.parentId
            ? "Sub todo added."
            : "Todo added and saved on this device.",
      );
    }

    closeTodoDialog();
  }

  async function copyTodoText(todo: Todo) {
    try {
      await navigator.clipboard.writeText(todo.text);
      setNotice("Todo text copied to clipboard.");
    } catch {
      setNotice("Could not copy todo text. Check clipboard permissions and try again.");
    }
  }

  function saveTag(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = tagInputRef.current?.value.trim() ?? "";
    if (!text) return;

    if (
      tags.some(
        (tag) =>
          tag.id !== editingTagId &&
          tag.text.toLocaleLowerCase() === text.toLocaleLowerCase(),
      )
    ) {
      setNotice("A tag with that name already exists.");
      return;
    }

    if (editingTagId) {
      setTags((currentTags) =>
        currentTags.map((tag) =>
          tag.id === editingTagId
            ? { ...tag, text, color: tagColor.toUpperCase() }
            : tag,
        ),
      );
      setNotice(`Tag "${text}" updated.`);
    } else {
      setTags((currentTags) => [
        ...currentTags,
        { id: makeId(), text, color: tagColor.toUpperCase() },
      ]);
      setNotice(`Tag "${text}" added.`);
    }
    setTagText("");
    setTagColor("#536bea");
    setEditingTagId(null);
  }

  function moveTag(tagId: string, direction: -1 | 1) {
    const currentIndex = tags.findIndex((tag) => tag.id === tagId);
    if (
      currentIndex < 0 ||
      currentIndex + direction < 0 ||
      currentIndex + direction >= tags.length
    ) {
      return;
    }

    previousTagPositionsRef.current = new Map(
      Array.from(
        document.querySelectorAll<HTMLElement>("[data-saved-tag-id]"),
      )
        .map((tagRow) => {
          const id = tagRow.dataset.savedTagId;
          return id ? ([id, tagRow.getBoundingClientRect()] as const) : null;
        })
        .filter((entry): entry is readonly [string, DOMRect] => entry !== null),
    );
    setTags((currentTags) => {
      const currentIndex = currentTags.findIndex((tag) => tag.id === tagId);
      const targetIndex = currentIndex + direction;
      if (
        currentIndex < 0 ||
        targetIndex < 0 ||
        targetIndex >= currentTags.length
      ) {
        return currentTags;
      }

      const nextTags = [...currentTags];
      [nextTags[currentIndex], nextTags[targetIndex]] = [
        nextTags[targetIndex],
        nextTags[currentIndex],
      ];
      return nextTags;
    });
  }

  function editTag(tag: TodoTag) {
    setEditingTagId(tag.id);
    setTagText(tag.text);
    setTagColor(tag.color);
    window.setTimeout(() => tagInputRef.current?.focus(), 0);
  }

  function requestTagDeletion(tag: TodoTag) {
    setDeleteConfirmation({ kind: "tag", tagId: tag.id, tagText: tag.text });
  }

  function toggleSelectedTag(tagId: string) {
    setSelectedTagIds((currentTagIds) =>
      currentTagIds.includes(tagId)
        ? currentTagIds.filter((currentTagId) => currentTagId !== tagId)
        : [...currentTagIds, tagId],
    );
  }

  function requestTodoDeletion(id: string) {
    const todoToDelete = todos.find((todo) => todo.id === id);
    if (!todoToDelete) return;

    const idsToDelete = new Set([id]);
    let foundDescendant = true;
    while (foundDescendant) {
      foundDescendant = false;
      for (const todo of todos) {
        if (
          todo.parentId &&
          idsToDelete.has(todo.parentId) &&
          !idsToDelete.has(todo.id)
        ) {
          idsToDelete.add(todo.id);
          foundDescendant = true;
        }
      }
    }

    setDeleteConfirmation({
      kind: "todo",
      todoText: todoToDelete.text,
      descendantCount: idsToDelete.size - 1,
      todoIds: idsToDelete,
    });
  }

  function confirmTodoDeletion() {
    if (!deleteConfirmation || deleteConfirmation.kind !== "todo") return;
    setTodos((currentTodos) =>
      currentTodos.filter((todo) => !deleteConfirmation.todoIds.has(todo.id)),
    );
    setNotice(
      deleteConfirmation.descendantCount > 0
        ? "Todo and its subtodos removed."
        : "Todo removed.",
    );
    setDeleteConfirmation(null);
  }

  function confirmTagDeletion() {
    if (!deleteConfirmation || deleteConfirmation.kind !== "tag") return;
    const { tagId, tagText: removedTagText } = deleteConfirmation;
    setTags((currentTags) => currentTags.filter((tag) => tag.id !== tagId));
    setTodos((currentTodos) =>
      currentTodos.map((todo) =>
        todo.tagIds?.includes(tagId)
          ? {
              ...todo,
              tagIds: todo.tagIds.filter((currentTagId) => currentTagId !== tagId),
            }
          : todo,
      ),
    );
    setSelectedTagIds((currentTagIds) =>
      currentTagIds.filter((currentTagId) => currentTagId !== tagId),
    );
    setSelectedTagFilterIds((currentFilterIds) => {
      const nextFilterIds = new Set(currentFilterIds);
      nextFilterIds.delete(tagId);
      return nextFilterIds;
    });
    if (editingTagId === tagId) {
      setEditingTagId(null);
      setTagText("");
      setTagColor("#536bea");
    }
    setNotice(`Tag "${removedTagText}" and its todo assignments were removed.`);
    setDeleteConfirmation(null);
  }

  function moveTodo(id: string, direction: -1 | 1) {
    const current = todos.find((todo) => todo.id === id);
    if (!current) return;

    const siblings = getSiblingTodos(current.parentId);
    const currentIndex = siblings.findIndex((todo) => todo.id === id);
    const targetIndex = currentIndex + direction;
    if (currentIndex < 0 || targetIndex < 0 || targetIndex >= siblings.length)
      return;

    [siblings[currentIndex], siblings[targetIndex]] = [
      siblings[targetIndex],
      siblings[currentIndex],
    ];
    const orderById = new Map(siblings.map((todo, index) => [todo.id, index]));
    previousRowPositionsRef.current = new Map(
      Array.from(document.querySelectorAll<HTMLElement>("[data-todo-id]"))
        .map((row) => {
          const rowId = row.dataset.todoId;
          return rowId ? ([rowId, row.getBoundingClientRect()] as const) : null;
        })
        .filter((entry): entry is readonly [string, DOMRect] => entry !== null),
    );
    setTodos((currentTodos) =>
      currentTodos.map((todo) =>
        orderById.has(todo.id)
          ? { ...todo, order: orderById.get(todo.id) }
          : todo,
      ),
    );
    setSortOrder("manual");
    setNotice(`Moved ${direction < 0 ? "up" : "down"}.`);
  }

  function createMetadata(parentTodo: Todo) {
    const siblings = todos.filter((todo) => todo.parentId === parentTodo.id);
    const existingTitles = new Set(
      siblings.map((todo) => todo.text.trim().toLocaleLowerCase()),
    );
    const titlesToAdd = METADATA_TODO_TITLES.filter(
      (title) => !existingTitles.has(title.toLocaleLowerCase()),
    );

    if (titlesToAdd.length === 0) {
      setNotice("Metadata subtodos already exist.");
      return;
    }

    const createdAt = new Date();
    const nextOrder =
      Math.max(-1, ...siblings.map((todo) => todo.order ?? -1)) + 1;
    const metadataTodos: Todo[] = titlesToAdd.map((text, index) => ({
      id: makeId(),
      text,
      estimatedHours: 4,
      completed: false,
      createdAt: createdAt.toISOString(),
      parentId: parentTodo.id,
      order: nextOrder + index,
      tagIds: [],
      treeLineColor: parentTodo.treeLineColor ?? DEFAULT_TREE_LINE_COLOR,
    }));

    setTodos((currentTodos) => [...currentTodos, ...metadataTodos]);
    setTodoCollapseState((currentState) => {
      if (!currentState.collapsedTodoIds.has(parentTodo.id)) return currentState;
      const collapsedTodoIds = new Set(currentState.collapsedTodoIds);
      collapsedTodoIds.delete(parentTodo.id);
      return { ...currentState, collapsedTodoIds };
    });
    setNotice(
      `Created ${metadataTodos.length} metadata sub todo${metadataTodos.length === 1 ? "" : "s"}.`,
    );
  }

  function getParentPath(parentId: string): string {
    const todoById = new Map(todos.map((todo) => [todo.id, todo]));
    const path: string[] = [];
    let current = todoById.get(parentId);
    while (current) {
      path.unshift(current.text);
      current = current.parentId ? todoById.get(current.parentId) : undefined;
    }
    return path.join(" › ");
  }

  function getTodoParentPathIds(parentId: string | null | undefined): string[] {
    const todoById = new Map(todos.map((todo) => [todo.id, todo]));
    const path: string[] = [];
    const visited = new Set<string>();
    let current = parentId ? todoById.get(parentId) : undefined;
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      path.unshift(current.id);
      current = current.parentId ? todoById.get(current.parentId) : undefined;
    }
    return path;
  }

  function getTodoDescendantIds(todoId: string): Set<string> {
    const descendantIds = new Set<string>();
    const pendingIds = [todoId];
    while (pendingIds.length > 0) {
      const currentId = pendingIds.pop();
      if (!currentId) continue;
      for (const todo of todos) {
        if (todo.parentId === currentId && !descendantIds.has(todo.id)) {
          descendantIds.add(todo.id);
          pendingIds.push(todo.id);
        }
      }
    }
    return descendantIds;
  }

  function openMoveTodoDialog(todo: Todo) {
    setMoveTodoSelections(getTodoParentPathIds(todo.parentId));
    setMoveTodoSearchByLevel([]);
    setOpenMoveTodoParentLevel(null);
    setActiveMoveTodoParentIndex(0);
    setMoveTodoDialog({
      todoId: todo.id,
      parentId: todo.parentId ?? null,
    });
  }

  function selectMoveTodoParent(
    level: number,
    parentId: string | null,
    isTopLevel: boolean,
  ) {
    setMoveTodoSelections((currentSelections) =>
      isTopLevel || parentId === null
        ? []
        : [...currentSelections.slice(0, level), parentId],
    );
    setMoveTodoDialog((currentDialog) =>
      currentDialog ? { ...currentDialog, parentId } : currentDialog,
    );
    setMoveTodoSearchByLevel((currentSearch) => currentSearch.slice(0, level));
    setOpenMoveTodoParentLevel(null);
  }

  function moveTodoToParent() {
    if (!moveTodoDialog) return;
    const todo = todos.find((item) => item.id === moveTodoDialog.todoId);
    if (!todo) {
      setMoveTodoDialog(null);
      setNotice("Could not find that todo.");
      return;
    }

    const currentParentId = todo.parentId ?? null;
    const nextParentId = moveTodoDialog.parentId;
    const descendantIds = getTodoDescendantIds(todo.id);
    if (
      nextParentId === currentParentId ||
      nextParentId === todo.id ||
      (nextParentId !== null && descendantIds.has(nextParentId))
    ) {
      setMoveTodoDialog(null);
      return;
    }
    if (nextParentId !== null && !todos.some((item) => item.id === nextParentId)) {
      setMoveTodoDialog(null);
      setNotice("Could not find the selected parent todo.");
      return;
    }

    const sourceSiblings = getSiblingTodos(currentParentId).filter(
      (sibling) => sibling.id !== todo.id,
    );
    const destinationSiblings = getSiblingTodos(nextParentId).filter(
      (sibling) => sibling.id !== todo.id,
    );
    const orderById = new Map<string, number>();
    sourceSiblings.forEach((sibling, index) => orderById.set(sibling.id, index));
    destinationSiblings.forEach((sibling, index) =>
      orderById.set(sibling.id, index),
    );
    orderById.set(todo.id, destinationSiblings.length);

    previousRowPositionsRef.current = new Map(
      Array.from(document.querySelectorAll<HTMLElement>("[data-todo-id]"))
        .map((row) => {
          const rowId = row.dataset.todoId;
          return rowId ? ([rowId, row.getBoundingClientRect()] as const) : null;
        })
        .filter((entry): entry is readonly [string, DOMRect] => entry !== null),
    );
    setTodos((currentTodos) =>
      currentTodos.map((item) => {
        if (item.id === todo.id) {
          return {
            ...item,
            parentId: nextParentId,
            order: destinationSiblings.length,
          };
        }
        const order = orderById.get(item.id);
        return order === undefined ? item : { ...item, order };
      }),
    );
    if (nextParentId !== null) {
      const todoById = new Map(todos.map((item) => [item.id, item]));
      const parentIdsToExpand = new Set<string>();
      let parent = todoById.get(nextParentId);
      while (parent && !parentIdsToExpand.has(parent.id)) {
        parentIdsToExpand.add(parent.id);
        parent = parent.parentId ? todoById.get(parent.parentId) : undefined;
      }
      setTodoCollapseState((currentState) => {
        const nextCollapsedIds = new Set(currentState.collapsedTodoIds);
        let changed = false;
        for (const parentId of parentIdsToExpand) {
          changed = nextCollapsedIds.delete(parentId) || changed;
        }
        return changed
          ? {
              ...currentState,
              collapsedTodoIds: nextCollapsedIds,
              collapseAllActive: false,
            }
          : currentState;
      });
    }
    setSortOrder("manual");
    setMoveTodoDialog(null);
    setNotice(
      nextParentId
        ? `Moved "${todo.text}" under "${todos.find((item) => item.id === nextParentId)?.text ?? "the selected todo"}".`
        : `Moved "${todo.text}" to the top level.`,
    );
  }

  function toggleTodoCollapsed(todoId: string) {
    setTodoCollapseState((currentState) => {
      const nextIds = new Set(currentState.collapsedTodoIds);
      if (nextIds.has(todoId)) nextIds.delete(todoId);
      else nextIds.add(todoId);
      return { ...currentState, collapsedTodoIds: nextIds };
    });
  }

  function toggleTagFilter(tagId: string) {
    const nextFilterIds = new Set(selectedTagFilterIds);
    if (nextFilterIds.has(tagId)) nextFilterIds.delete(tagId);
    else nextFilterIds.add(tagId);
    setSelectedTagFilterIds(nextFilterIds);

    const matchingTodos = todos.filter(
      (todo) => todo.tagIds?.some((selectedId) => nextFilterIds.has(selectedId)),
    );
    if (matchingTodos.length === 0) return;

    const todoById = new Map(todos.map((todo) => [todo.id, todo]));
    const ancestorIds = new Set<string>();
    for (const todo of matchingTodos) {
      const visitedIds = new Set([todo.id]);
      let parentId = todo.parentId;
      while (parentId && !visitedIds.has(parentId)) {
        visitedIds.add(parentId);
        ancestorIds.add(parentId);
        parentId = todoById.get(parentId)?.parentId;
      }
    }

    setTodoCollapseState((currentState) => {
      const collapsedTodoIds = new Set(currentState.collapsedTodoIds);
      let changed = false;
      for (const ancestorId of ancestorIds) {
        changed = collapsedTodoIds.delete(ancestorId) || changed;
      }
      return changed
        ? {
            ...currentState,
            collapsedTodoIds,
            collapseAllActive: false,
          }
        : currentState;
    });

    const sortedMatchingTodos = matchingTodos.sort(sortTodos);
    pendingTagFilterScrollRef.current = sortedMatchingTodos[0].id;
  }

  function renderTodoRows(nodes: TodoNode[], depth = 0): ReactNode[] {
    return nodes.map((todo) => {
      const hasChildren = todo.children.length > 0;
      const isCollapsed =
        collapsedTodoIds.has(todo.id) &&
        !searchExpandedTodoIds.has(todo.id);

      return (
        <div
          className={`todo-node${depth === 0 ? " todo-node-top-level" : ""}`}
          key={todo.id}
        >
          <div
            data-todo-id={todo.id}
            className={`todo-row${isTodoActionColumnVisible ? "" : " todo-row-actions-hidden"}${hasChildren ? " todo-row-has-children" : ""}`}
          >
            <div className="todo-text todo-title-cell">
              <span
                className={`todo-title-group${hasChildren ? " todo-title-group-collapsible" : ""}`}
              >
                {hasChildren ? (
                  <button
                    className="todo-expand-button"
                    type="button"
                    aria-expanded={!isCollapsed}
                    aria-controls={`todo-children-${todo.id}`}
                    aria-label={`${isCollapsed ? "Expand" : "Collapse"} subtodos for ${todo.text}`}
                    onClick={() => toggleTodoCollapsed(todo.id)}
                  >
                    <svg viewBox="0 0 20 20" aria-hidden="true">
                      <rect x="3" y="3" width="14" height="14" rx="1" />
                      <path d="M7 10h6" />
                      <path
                        className="todo-expand-symbol-vertical"
                        d="M10 7v6"
                      />
                    </svg>
                    <span className="todo-title">
                      {renderHighlightedText(todo.text, todo.id)}
                    </span>
                  </button>
                ) : (
                  <span className="todo-title">
                    {renderHighlightedText(todo.text, todo.id)}
                  </span>
                )}
              </span>
              {typeof todo.estimatedHours === "number" && (
                <span
                  className="todo-estimate-badge"
                  aria-label={`${todo.estimatedHours} estimated hours`}
                  title={`Estimated ${todo.estimatedHours} hours`}
                >
                  {todo.estimatedHours}H
                </span>
              )}
              {todo.tagIds && todo.tagIds.length > 0 && (
                <span className="todo-tags" role="list" aria-label="Todo tags">
                  {todo.tagIds.map((tagId) => {
                    const tag = tagsById.get(tagId);
                    if (!tag) return null;

                    return (
                      <span
                        className="todo-tag"
                        key={tag.id}
                        role="listitem"
                        style={{
                          backgroundColor: tag.color,
                          color: getTagTextColor(tag.color),
                        }}
                      >
                        {tag.text}
                      </span>
                    );
                  })}
                </span>
              )}
            </div>
            <div
              className="row-actions-cell"
              hidden={!isTodoActionColumnVisible}
            >
              <div className="row-actions">
                {isSuperSortMode ? (
                  <>
                    <button
                      className="move-todo-button"
                      type="button"
                      disabled={getSiblingTodos(todo.parentId)[0]?.id === todo.id}
                      onClick={() => moveTodo(todo.id, -1)}
                      aria-label={`Move ${todo.text} up`}
                      title="Move up"
                    >
                      <svg viewBox="0 0 20 20" aria-hidden="true">
                        <path d="m5 12 5-5 5 5" />
                      </svg>
                    </button>
                    <button
                      className="move-todo-button"
                      type="button"
                      disabled={getSiblingTodos(todo.parentId).at(-1)?.id === todo.id}
                      onClick={() => moveTodo(todo.id, 1)}
                      aria-label={`Move ${todo.text} down`}
                      title="Move down"
                    >
                      <svg viewBox="0 0 20 20" aria-hidden="true">
                        <path d="m5 8 5 5 5-5" />
                      </svg>
                    </button>
                  </>
                ) : (
                  <>
                <button
                  className="add-subtodo-button"
                  type="button"
                  onClick={() => openAddDialog(todo.id)}
                  aria-label={`Add sub todo under ${todo.text}`}
                  title="Add sub todo"
                >
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M10 4v12M4 10h12" />
                  </svg>
                </button>
                <button
                  className="edit-todo-button"
                  type="button"
                  onClick={() => openEditDialog(todo)}
                  aria-label={`Edit todo: ${todo.text}`}
                  title="Edit todo"
                >
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="m12.5 4.5 3 3M4 16l3.5-.7L16 6.8 13.2 4 4.7 12.5 4 16Z" />
                  </svg>
                </button>
                <div className="todo-actions-menu">
                  <button
                    className="todo-actions-menu-button"
                    type="button"
                    onClick={(event) => {
                      const buttonRect = event.currentTarget.getBoundingClientRect();
                      if (todoActionsMenu?.id === todo.id) {
                        setTodoActionsMenu(null);
                        return;
                      }
                      const dropdownHeight = 288;
                      const opensUp =
                        buttonRect.bottom + dropdownHeight > window.innerHeight;
                      setTodoActionsMenu({
                        id: todo.id,
                        left: Math.max(8, buttonRect.right - 176),
                        top: opensUp
                          ? buttonRect.top - 4
                          : buttonRect.bottom + 4,
                        opensUp,
                      });
                    }}
                    aria-expanded={todoActionsMenu?.id === todo.id}
                    aria-haspopup="menu"
                    aria-label={`More actions for ${todo.text}`}
                    title="More actions"
                  >
                    <svg viewBox="0 0 20 20" aria-hidden="true">
                      <circle cx="4" cy="10" r="1.3" />
                      <circle cx="10" cy="10" r="1.3" />
                      <circle cx="16" cy="10" r="1.3" />
                    </svg>
                  </button>
                  {todoActionsMenu?.id === todo.id && (
                    <div
                      className="todo-actions-dropdown"
                      role="menu"
                      style={{
                        left: todoActionsMenu.left,
                        top: todoActionsMenu.top,
                        transform: todoActionsMenu.opensUp ? "translateY(-100%)" : undefined,
                      }}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setTodoActionsMenu(null);
                          openMoveTodoDialog(todo);
                        }}
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true">
                          <path d="M4 5h7a3 3 0 0 1 3 3v7m0 0-3-3m3 3 3-3M4 5l3-3M4 5l3 3" />
                        </svg>
                        Move todo
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setTodoActionsMenu(null);
                          createMetadata(todo);
                        }}
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true">
                          <path d="M3.5 3.5h5v5h-5zM11.5 3.5h5v5h-5zM3.5 11.5h5v5h-5zM11.5 11.5h5v5h-5z" />
                        </svg>
                        Create metadata
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={getSiblingTodos(todo.parentId)[0]?.id === todo.id}
                        onClick={() => {
                          setTodoActionsMenu(null);
                          moveTodo(todo.id, -1);
                        }}
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 12 5-5 5 5" /></svg>
                        Move up
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={getSiblingTodos(todo.parentId).at(-1)?.id === todo.id}
                        onClick={() => {
                          setTodoActionsMenu(null);
                          moveTodo(todo.id, 1);
                        }}
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 8 5 5 5-5" /></svg>
                        Move down
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setTodoActionsMenu(null);
                          openAddDialog(todo.parentId ?? null, {
                            todoId: todo.id,
                            position: "before",
                          });
                        }}
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true">
                          <path d="M10 4v12M4 10h12M16 4H4" />
                        </svg>
                        Add todo before
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setTodoActionsMenu(null);
                          openAddDialog(todo.parentId ?? null, {
                            todoId: todo.id,
                            position: "after",
                          });
                        }}
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true">
                          <path d="M10 4v12M4 10h12M4 16h12" />
                        </svg>
                        Add todo after
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setTodoActionsMenu(null);
                          void copyTodoText(todo);
                        }}
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true">
                          <path d="M7 6V4h9v10h-2M4 7h9v9H4z" />
                        </svg>
                        Copy todo
                      </button>
                      <button
                        className="todo-actions-dropdown-delete"
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setTodoActionsMenu(null);
                          requestTodoDeletion(todo.id);
                        }}
                      >
                        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.5 6h11m-9.5 0 .6 10h5.8l.6-10M8 6V4h4v2m-3 3v4m2-4v4" /></svg>
                        Delete todo
                      </button>
                    </div>
                  )}
                </div>
                  </>
                )}
              </div>
            </div>
          </div>
          {hasChildren && (
            <div
              className="todo-children"
              id={`todo-children-${todo.id}`}
              data-collapsed={isCollapsed}
              aria-hidden={isCollapsed}
              inert={isCollapsed || undefined}
            >
              <div
                className="todo-children-inner"
                style={
                  {
                    "--todo-branch-color":
                      todo.treeLineColor ?? DEFAULT_TREE_LINE_COLOR,
                  } as CSSProperties
                }
              >
                {renderTodoRows(todo.children, depth + 1)}
              </div>
            </div>
          )}
        </div>
      );
    });
  }

  function downloadBackup() {
    const exportedAt = new Date();
    const backup: BackupFile = {
      format: "knowledge-base-todos",
      version: 1,
      exportedAt: exportedAt.toISOString(),
      todos,
      tags,
    };
    const file = new Blob([JSON.stringify(backup, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    const filenameDate = new Intl.DateTimeFormat("en-US", {
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).formatToParts(exportedAt);
    const filenameParts = Object.fromEntries(
      filenameDate.map(({ type, value }) => [type, value]),
    );
    link.download = `kb_${filenameParts.day}_${filenameParts.month}_${filenameParts.hour}_${filenameParts.minute}_${filenameParts.dayPeriod}.json`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice("Your todo backup has been downloaded.");
  }

  async function uploadBackup(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        !("format" in parsed) ||
        parsed.format !== "knowledge-base-todos" ||
        !("version" in parsed) ||
        parsed.version !== 1 ||
        !("todos" in parsed) ||
        !isValidTodoCollection(parsed.todos) ||
        ("tags" in parsed &&
          (!Array.isArray(parsed.tags) || !parsed.tags.every(isTodoTag)))
      ) {
        throw new Error("This file is not a valid Knowledge Base backup.");
      }

      setTodos(parsed.todos.map(migrateTodo));
      if ("tags" in parsed && Array.isArray(parsed.tags)) setTags(parsed.tags);
      setNotice(
        `Backup restored: ${parsed.todos.length} todo${parsed.todos.length === 1 ? "" : "s"} imported.`,
      );
    } catch (error) {
      setNotice(
        error instanceof Error && error.message.startsWith("This file")
          ? error.message
          : "Could not read that file. Choose a valid Knowledge Base JSON backup.",
      );
    } finally {
      event.target.value = "";
    }
  }

  const moveTodoSource = moveTodoDialog
    ? todos.find((todo) => todo.id === moveTodoDialog.todoId)
    : undefined;
  const moveTodoDescendantIds = moveTodoDialog
    ? getTodoDescendantIds(moveTodoDialog.todoId)
    : new Set<string>();
  const moveTodoParentLevels: Array<{
    parentId: string | null;
    children: Todo[];
    selectedTodoId: string | null;
  }> = [];
  if (moveTodoDialog && moveTodoSource) {
    let parentId: string | null = null;
    for (let level = 0; level <= moveTodoSelections.length; level += 1) {
      const children = getSiblingTodos(parentId).filter(
        (todo) =>
          todo.id !== moveTodoSource.id &&
          !moveTodoDescendantIds.has(todo.id),
      );
      if (level > 0 && children.length === 0) break;

      const selectedTodoId = moveTodoSelections[level] ?? null;
      moveTodoParentLevels.push({ parentId, children, selectedTodoId });
      if (!selectedTodoId || !children.some((todo) => todo.id === selectedTodoId))
        break;
      parentId = selectedTodoId;
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Knowledge Base home">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none">
              <path d="M5 4.75A2.75 2.75 0 0 1 7.75 2H20v17H7.75A2.75 2.75 0 0 0 5 21.75v-17Z" />
              <path d="M5 5v16.75M9 7h7M9 11h7" />
            </svg>
          </span>
          <span>Knowledge Base</span>
        </a>

        <div className="header-actions">
          <button
            className="button button-secondary"
            type="button"
            onClick={downloadBackup}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M10 2.5v9m0 0 3.5-3.5M10 11.5 6.5 8M3.5 13v3.5h13V13" />
            </svg>
            <span>Download data</span>
          </button>
          <button
            className="button button-primary"
            type="button"
            onClick={() => fileInputRef.current?.click()}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M10 13.5v-9m0 0L6.5 8M10 4.5 13.5 8M3.5 13v3.5h13V13" />
            </svg>
            <span>Upload data</span>
          </button>
          <button
            className="button button-secondary theme-toggle-button"
            type="button"
            aria-label={`Switch to ${isDarkMode ? "light" : "dark"} mode`}
            title={`Switch to ${isDarkMode ? "light" : "dark"} mode`}
            onClick={() => {
              const nextDarkMode = !isDarkMode;
              setIsDarkMode(nextDarkMode);
              try {
                localStorage.setItem(
                  THEME_STORAGE_KEY,
                  nextDarkMode ? "dark" : "light",
                );
              } catch {
                setNotice("Your browser could not save the appearance setting.");
              }
            }}
          >
            {isDarkMode ? (
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="10" cy="10" r="3.5" />
                <path d="M10 2v2m0 12v2M2 10h2m12 0h2M4.34 4.34l1.42 1.42m8.48 8.48 1.42 1.42m0-11.32-1.42 1.42m-8.48 8.48-1.42 1.42" />
              </svg>
            ) : (
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M16.7 12.4A7 7 0 0 1 7.6 3.3 7 7 0 1 0 16.7 12.4Z" />
              </svg>
            )}
            <span>{isDarkMode ? "Light mode" : "Dark mode"}</span>
          </button>
          <input
            ref={fileInputRef}
            className="visually-hidden"
            type="file"
            accept=".json,application/json"
            aria-label="Choose a Knowledge Base JSON backup"
            onChange={uploadBackup}
          />
        </div>
      </header>

      <main id="top" className="main-content">
        <section className="todo-card" aria-labelledby="todo-heading">
          <div className="card-heading">
            <div className="todo-tools">
              <div className="todo-create-actions">
                <button
                  className="todo-action-icon add-button"
                  type="button"
                  onClick={() => openAddDialog()}
                  aria-label="Add todo"
                  title="Add todo"
                >
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M10 4v12M4 10h12" />
                  </svg>
                </button>
                <button
                  className="todo-action-icon"
                  type="button"
                  onClick={() => {
                    setTagText("");
                    setTagColor("#536bea");
                    setEditingTagId(null);
                    setIsTagDialogOpen(true);
                  }}
                  aria-label="Add tag"
                  title="Add tag"
                >
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M3.5 4.5h7l6 6-6 6-7-7v-5Z" />
                    <circle cx="7" cy="8" r="1" />
                  </svg>
                </button>
                <button
                  className="reset-filter-button"
                  type="button"
                  onClick={() => {
                    setSearchText("");
                    setSearchMatchIndex(0);
                    setSelectedTagFilterIds(new Set());
                    setSortOrder("manual");
                    setTodoCollapseState({
                      collapsedTodoIds: new Set(),
                      collapseAllActive: false,
                    });
                    setShowTodoActions(false);
                    setIsSuperSortMode(false);
                    setIsSortMenuOpen(false);
                    try {
                      localStorage.setItem(SEARCH_STORAGE_KEY, "");
                    } catch {
                      setNotice("Your browser could not save the reset.");
                    }
                  }}
                  aria-label="Reset all filters and view settings"
                  title="Reset filters and view settings"
                >
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="M4.2 6.1A7 7 0 1 1 3 10" />
                    <path d="M3 3v4h4" />
                  </svg>
                </button>
              </div>
              <div className="todo-toolbar-actions">
                <div className="sort-menu-container" ref={sortMenuRef}>
                  <button
                    ref={sortButtonRef}
                    className="sort-menu-button"
                    type="button"
                    aria-label="Sort todos"
                    aria-haspopup="menu"
                    aria-expanded={isSortMenuOpen}
                    aria-controls="todo-sort-menu"
                    title="Sort todos"
                    onClick={() => setIsSortMenuOpen((open) => !open)}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                        event.preventDefault();
                        setIsSortMenuOpen(true);
                        window.setTimeout(() => {
                          const items =
                            sortMenuRef.current?.querySelectorAll<HTMLButtonElement>(
                              '[role="menuitemradio"]',
                            );
                          items?.[
                            event.key === "ArrowDown" ? 0 : items.length - 1
                          ]?.focus();
                        }, 0);
                      }
                    }}
                  >
                    <svg viewBox="0 0 20 20" aria-hidden="true">
                      <path d="M4 5h12M6.5 10h7M9 15h2" />
                      <path d="m13 8 3 2-3 2" />
                    </svg>
                  </button>
                  {isSortMenuOpen && (
                    <div
                      className="sort-menu"
                      id="todo-sort-menu"
                      role="menu"
                      aria-label="Sort todos"
                      onKeyDown={(event) => {
                        if (
                          !["ArrowDown", "ArrowUp", "Home", "End"].includes(
                            event.key,
                          )
                        ) {
                          return;
                        }
                        event.preventDefault();
                        const items = Array.from(
                          event.currentTarget.querySelectorAll<HTMLButtonElement>(
                            '[role="menuitemradio"]',
                          ),
                        );
                        const currentIndex = items.indexOf(
                          document.activeElement as HTMLButtonElement,
                        );
                        const nextIndex =
                          event.key === "Home"
                            ? 0
                            : event.key === "End"
                              ? items.length - 1
                              : (currentIndex +
                                  (event.key === "ArrowDown" ? 1 : -1) +
                                  items.length) %
                                items.length;
                        items[nextIndex]?.focus();
                      }}
                    >
                      {[
                        ["manual", "Manual order"],
                        ["newest", "Newest first"],
                        ["oldest", "Oldest first"],
                        ["title-asc", "Title A–Z"],
                        ["title-desc", "Title Z–A"],
                        ["status", "To do first"],
                      ].map(([value, label]) => (
                        <button
                          className="sort-menu-item"
                          key={value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={sortOrder === value}
                          onClick={() => {
                            setSortOrder(value);
                            setIsSortMenuOpen(false);
                            sortButtonRef.current?.focus();
                          }}
                        >
                          <span>{label}</span>
                          {sortOrder === value && (
                            <svg viewBox="0 0 20 20" aria-hidden="true">
                              <path d="m4 10 4 4 8-8" />
                            </svg>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <button
                  className="todo-tree-button"
                  type="button"
                  aria-label="Collapse all todos"
                  title="Collapse all todos"
                  disabled={parentTodoIds.length === 0}
                  onClick={() => {
                    setTodoCollapseState({
                      collapsedTodoIds: new Set(parentTodoIds),
                      collapseAllActive: true,
                    });
                  }}
                >
                  <span aria-hidden="true">Cl</span>
                </button>
                <button
                  className="todo-tree-button"
                  type="button"
                  aria-label="Expand all todos"
                  title="Expand all todos"
                  disabled={parentTodoIds.length === 0}
                  onClick={() => {
                    setTodoCollapseState({
                      collapsedTodoIds: new Set(),
                      collapseAllActive: false,
                    });
                  }}
                >
                  <span aria-hidden="true">Ex</span>
                </button>
              </div>
            </div>
          </div>
          <div className="search-sort-tools">
            <div className="search-control-wrapper">
            <label className="search-control">
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <circle cx="8.75" cy="8.75" r="5.75" />
                <path d="m13 13 4 4" />
              </svg>
              <span className="visually-hidden">Search todos</span>
              <input
                type="search"
                value={searchText}
                onChange={(event) => {
                  const nextSearchText = event.target.value;
                  pendingSearchScrollRef.current = true;
                  setSearchScrollRequest((request) => request + 1);
                  setSearchText(nextSearchText);
                  setSearchMatchIndex(0);
                  try {
                    localStorage.setItem(SEARCH_STORAGE_KEY, nextSearchText);
                  } catch {
                    setNotice("Your browser could not save the search.");
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || matchingTodoIds.length === 0) {
                    return;
                  }
                  event.preventDefault();
                  navigateSearchMatch(1);
                }}
                placeholder="Search todos"
                aria-label="Search todos"
              />
            </label>
            </div>
            <button
              className="search-match-button"
              type="button"
              onClick={() => navigateSearchMatch(-1)}
              disabled={matchingTodoIds.length === 0}
              aria-label="Find previous matching todo"
              title="Find previous"
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="m12.5 4.5-5.5 5.5 5.5 5.5" />
              </svg>
            </button>
            <button
              className="search-match-button"
              type="button"
              onClick={() => navigateSearchMatch(1)}
              disabled={matchingTodoIds.length === 0}
              aria-label="Find next matching todo"
              title="Find next"
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="m7.5 4.5 5.5 5.5-5.5 5.5" />
              </svg>
            </button>
            <button
              className="super-sort-button"
              type="button"
              aria-pressed={isSuperSortMode}
              aria-label={`Turn ${isSuperSortMode ? "off" : "on"} Super sort mode`}
              title={`${isSuperSortMode ? "Turn off" : "Turn on"} Super sort mode`}
              onClick={() => {
                const nextSuperSortMode = !isSuperSortMode;
                setIsSuperSortMode(nextSuperSortMode);
                setTodoActionsMenu(null);
                if (nextSuperSortMode) setSortOrder("manual");
              }}
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <path d="M7 3v14m0 0-3-3m3 3 3-3M13 17V4m0 0-3 3m3-3 3 3" />
              </svg>
            </button>
            <button
              className="button button-secondary toggle-actions-button sticky-actions-toggle"
              type="button"
              onClick={() => {
                if (isSuperSortMode) {
                  setIsSuperSortMode(false);
                  setShowTodoActions(true);
                } else {
                  setShowTodoActions((visible) => !visible);
                }
              }}
              aria-pressed={isTodoActionColumnVisible}
              aria-label={
                isSuperSortMode
                  ? "Exit Super sort and show all todo actions"
                  : `${showTodoActions ? "Hide" : "Show"} todo actions`
              }
              title={
                isSuperSortMode
                  ? "Exit Super sort and show all actions"
                  : `${showTodoActions ? "Hide" : "Show"} actions`
              }
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                {isTodoActionColumnVisible ? (
                  <>
                    <path d="M2.5 10s2.7-5 7.5-5 7.5 5 7.5 5-2.7 5-7.5 5-7.5-5-7.5-5Z" />
                    <circle cx="10" cy="10" r="2" />
                  </>
                ) : (
                  <>
                    <path d="m3 3 14 14M8.6 5.2A8.2 8.2 0 0 1 10 5c4.8 0 7.5 5 7.5 5a11 11 0 0 1-2.2 2.8M6.2 6.2C3.8 7.5 2.5 10 2.5 10s2.7 5 7.5 5c.8 0 1.6-.2 2.3-.4" />
                    <path d="M8.6 8.6a2 2 0 0 0 2.8 2.8" />
                  </>
                )}
              </svg>
              <span>{showTodoActions ? "Hide actions" : "Show actions"}</span>
            </button>
          </div>
          {tags.length > 0 && (
            <div
              className="tag-filter-bar"
              role="group"
              aria-label="Filter todos by tag"
              tabIndex={0}
            >
              <button
                className={`tag-filter-button tag-filter-all${selectedTagFilterIds.size === 0 ? " tag-filter-selected" : ""}`}
                type="button"
                aria-pressed={selectedTagFilterIds.size === 0}
                onClick={() => setSelectedTagFilterIds(new Set())}
              >
                All tags
              </button>
              {tags.map((tag) => {
                const isSelected = selectedTagFilterIds.has(tag.id);
                return (
                  <button
                    className={`tag-filter-button${isSelected ? " tag-filter-selected" : ""}`}
                    key={tag.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => toggleTagFilter(tag.id)}
                    style={{
                      backgroundColor: tag.color,
                      color: getTagTextColor(tag.color),
                    }}
                  >
                    {isSelected && (
                      <svg
                        className="tag-filter-check"
                        viewBox="0 0 16 16"
                        aria-hidden="true"
                      >
                        <path d="m3 8 3.2 3.2L13 4.5" />
                      </svg>
                    )}
                    {tag.text}
                  </button>
                );
              })}
            </div>
          )}
          <div className="table-wrap">
            <div className="todo-list">
              <div
                className={`todo-list-header${isTodoActionColumnVisible ? "" : " todo-list-header-actions-hidden"}`}
                aria-hidden="true"
              >
                <span>Todo</span>
                {isTodoActionColumnVisible && (
                  <span>{isSuperSortMode ? "Order" : "Actions"}</span>
                )}
              </div>
              {todos.length === 0 ? (
                <div className="empty-state">
                  <span className="empty-icon" aria-hidden="true">
                    ✳
                  </span>
                  <strong>Your list is taking a breath.</strong>
                  <span>Add your first todo above to get started.</span>
                </div>
              ) : visibleTree.length > 0 ? (
                renderTodoRows(visibleTree)
              ) : (
                <div className="empty-state tag-filter-empty">
                  <strong>No todos have this tag.</strong>
                  <span>Select another tag or choose All tags.</span>
                </div>
              )}
            </div>
          </div>
          <p className="storage-note">
            <span className="storage-dot" aria-hidden="true" /> Saved in this
            browser on this device
          </p>
          <p className="visually-hidden" aria-live="polite">
            {notice}
          </p>
        </section>
      </main>

      {todoDialog && (
        <div
          className="dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeTodoDialog();
          }}
        >
          <section
            className="add-dialog todo-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="todo-dialog-title"
          >
            <div className="dialog-heading">
              <div>
                <p className="dialog-eyebrow">
                  {todoDialog.mode === "edit"
                    ? "EDIT TODO"
                    : todoDialog.parentId
                      ? "NESTED TODO"
                      : "NEW ITEM"}
                </p>
                <h2 id="todo-dialog-title">
                  {todoDialog.mode === "edit"
                    ? "Edit todo"
                    : todoDialog.parentId
                      ? "Add a sub todo"
                      : "Add a todo"}
                </h2>
              </div>
              <button
                className="dialog-close"
                type="button"
                onClick={closeTodoDialog}
                aria-label="Close dialog"
              >
                ×
              </button>
            </div>
            {todoDialog.mode === "add" && todoDialog.parentId && (
              <p className="parent-context">
                This sub todo will be added under{" "}
                <strong>{getParentPath(todoDialog.parentId)}</strong>
              </p>
            )}
            <form className="dialog-form" onSubmit={saveTodo}>
              <div className="todo-name-estimate-row">
                <div className="todo-name-field">
                  <label htmlFor="todo-name">Todo name</label>
                  <TodoTextEditor
                    id="todo-name"
                    value={todoText}
                    onChange={setTodoText}
                    editorRef={todoInputRef}
                  />
                </div>
                <input
                  className="todo-estimated-hours"
                  id="todo-estimated-hours"
                  type="number"
                  min="0.1"
                  step="any"
                  value={estimatedHours}
                  onChange={(event) => setEstimatedHours(event.target.value)}
                  aria-label="Estimated hours"
                  title="Estimated hours"
                />
              </div>
              <fieldset className="todo-tag-picker">
                <legend>Tags</legend>
                {tags.length === 0 ? (
                  <p className="tag-picker-empty">
                    No tags yet. Use the tag icon above to create one.
                  </p>
                ) : (
                  <div className="tag-picker-options">
                    {tags.map((tag) => (
                      <label className="tag-picker-option" key={tag.id}>
                        <input
                          type="checkbox"
                          checked={selectedTagIds.includes(tag.id)}
                          onChange={() => toggleSelectedTag(tag.id)}
                        />
                        <span
                          className="todo-tag"
                          style={{
                            backgroundColor: tag.color,
                            color: getTagTextColor(tag.color),
                          }}
                        >
                          {tag.text}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
              <div className="tree-line-color-control">
                <label htmlFor="todo-tree-line-color">
                  Subtodo tree line color
                </label>
                <input
                  id="todo-tree-line-color"
                  type="color"
                  value={treeLineColor}
                  onChange={(event) => setTreeLineColor(event.target.value)}
                  aria-describedby="todo-tree-line-color-help"
                />
                <span
                  className="tree-line-color-help"
                  id="todo-tree-line-color-help"
                >
                  Used for the connector lines of this todo&apos;s subtodos.
                </span>
              </div>
              <div className="dialog-actions">
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={closeTodoDialog}
                >
                  Cancel
                </button>
                <button
                  className="button button-primary"
                  type="submit"
                >
                  {todoDialog.mode === "edit"
                    ? "Save changes"
                    : todoDialog.parentId
                      ? "Add sub todo"
                      : "Add todo"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {moveTodoDialog && moveTodoSource && (
        <div
          className="dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setMoveTodoDialog(null);
            }
          }}
        >
          <section
            className="add-dialog move-todo-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="move-todo-dialog-title"
          >
            <div className="dialog-heading">
              <div>
                <p className="dialog-eyebrow">MOVE TODO</p>
                <h2 id="move-todo-dialog-title">Choose a parent</h2>
              </div>
              <button
                className="dialog-close"
                type="button"
                onClick={() => setMoveTodoDialog(null)}
                aria-label="Close move todo dialog"
              >
                ×
              </button>
            </div>
            <p className="move-todo-description">
              Move <strong>{moveTodoSource.text}</strong> and all its subtodos.
            </p>
            <form
              className="dialog-form"
              onSubmit={(event) => {
                event.preventDefault();
                moveTodoToParent();
              }}
            >
              <div className="move-todo-parent-levels">
                {moveTodoParentLevels.map((parentLevel, level) => {
                  const options = [
                    ...(level === 0
                      ? [
                          {
                            id: null,
                            label: "Top level",
                            isTopLevel: true,
                          },
                        ]
                      : []),
                    ...parentLevel.children.map((todo) => ({
                      id: todo.id,
                      label: todo.text,
                      isTopLevel: false,
                    })),
                  ];
                  const searchText = moveTodoSearchByLevel[level] ?? "";
                  const normalizedSearchText =
                    searchText.trim().toLocaleLowerCase();
                  const filteredOptions = options.filter((option) =>
                    option.label
                      .toLocaleLowerCase()
                      .includes(normalizedSearchText),
                  );
                  const selectedOption =
                    level === 0 && moveTodoSelections.length === 0
                      ? options[0]
                      : options.find(
                          (option) =>
                            option.id === moveTodoSelections[level],
                        );
                  const isOpen = openMoveTodoParentLevel === level;
                  const activeOption =
                    filteredOptions[activeMoveTodoParentIndex];
                  const inputId = `move-todo-parent-${level}`;
                  const listId = `move-todo-parent-options-${level}`;
                  const parentTodo = todos.find(
                    (todo) => todo.id === parentLevel.parentId,
                  );

                  return (
                    <div className="move-todo-parent-level" key={inputId}>
                      <label htmlFor={inputId}>
                        {level === 0
                          ? "Root-level todo"
                          : `Subtodo under ${parentTodo?.text ?? "selected todo"}`}
                      </label>
                      <div className="move-todo-parent-picker">
                        <input
                          id={inputId}
                          className="move-todo-parent-search"
                          type="search"
                          role="combobox"
                          aria-autocomplete="list"
                          aria-expanded={isOpen}
                          aria-controls={listId}
                          aria-activedescendant={
                            isOpen && activeOption
                              ? `move-todo-parent-option-${level}-${activeOption.id ?? "top-level"}`
                              : undefined
                          }
                          value={isOpen ? searchText : selectedOption?.label ?? ""}
                          placeholder={
                            level === 0
                              ? "Choose top level or a root todo"
                              : "Choose a subtodo"
                          }
                          onFocus={() => {
                            setMoveTodoSearchByLevel((currentSearch) => {
                              const nextSearch = [...currentSearch];
                              nextSearch[level] = "";
                              return nextSearch;
                            });
                            setOpenMoveTodoParentLevel(level);
                            setActiveMoveTodoParentIndex(
                              Math.max(
                                0,
                                options.findIndex((option) =>
                                  option.isTopLevel
                                    ? level === 0 &&
                                      moveTodoSelections.length === 0
                                    : option.id ===
                                      moveTodoSelections[level],
                                ),
                              ),
                            );
                          }}
                          onChange={(event) => {
                            const nextSearchText = event.target.value;
                            setMoveTodoSearchByLevel((currentSearch) => {
                              const nextSearch = [...currentSearch];
                              nextSearch[level] = nextSearchText;
                              return nextSearch;
                            });
                            setActiveMoveTodoParentIndex(0);
                            setOpenMoveTodoParentLevel(level);
                          }}
                          onBlur={() =>
                            setOpenMoveTodoParentLevel((currentLevel) =>
                              currentLevel === level ? null : currentLevel,
                            )
                          }
                          onKeyDown={(event) => {
                            if (event.key === "Escape" && isOpen) {
                              event.preventDefault();
                              event.stopPropagation();
                              setOpenMoveTodoParentLevel(null);
                              setMoveTodoSearchByLevel((currentSearch) => {
                                const nextSearch = [...currentSearch];
                                nextSearch[level] = "";
                                return nextSearch;
                              });
                            } else if (event.key === "ArrowDown") {
                              event.preventDefault();
                              setOpenMoveTodoParentLevel(level);
                              setActiveMoveTodoParentIndex((index) =>
                                Math.min(
                                  index + 1,
                                  filteredOptions.length - 1,
                                ),
                              );
                            } else if (event.key === "ArrowUp") {
                              event.preventDefault();
                              setOpenMoveTodoParentLevel(level);
                              setActiveMoveTodoParentIndex((index) =>
                                Math.max(index - 1, 0),
                              );
                            } else if (event.key === "Enter" && isOpen) {
                              event.preventDefault();
                              if (activeOption) {
                                selectMoveTodoParent(
                                  level,
                                  activeOption.id,
                                  activeOption.isTopLevel,
                                );
                              }
                            }
                          }}
                          onClick={() => {
                            if (!isOpen) {
                              setMoveTodoSearchByLevel((currentSearch) => {
                                const nextSearch = [...currentSearch];
                                nextSearch[level] = "";
                                return nextSearch;
                              });
                              setOpenMoveTodoParentLevel(level);
                            }
                          }}
                        />
                        {isOpen && (
                          <div
                            className="move-todo-parent-options"
                            id={listId}
                            role="listbox"
                            aria-label={
                              level === 0
                                ? "Root-level todos"
                                : `Subtodos under ${parentTodo?.text ?? "selected todo"}`
                            }
                          >
                            {filteredOptions.length > 0 ? (
                              filteredOptions.map((option, index) => (
                                <div
                                  className={`move-todo-parent-option${index === activeMoveTodoParentIndex ? " move-todo-parent-option-active" : ""}`}
                                  id={`move-todo-parent-option-${level}-${option.id ?? "top-level"}`}
                                  key={option.id ?? "top-level"}
                                  role="option"
                                  aria-selected={
                                    option.isTopLevel
                                      ? level === 0 &&
                                        moveTodoSelections.length === 0
                                      : option.id ===
                                        moveTodoSelections[level]
                                  }
                                  onMouseDown={(event) =>
                                    event.preventDefault()
                                  }
                                  onMouseEnter={() =>
                                    setActiveMoveTodoParentIndex(index)
                                  }
                                  onClick={() =>
                                    selectMoveTodoParent(
                                      level,
                                      option.id,
                                      option.isTopLevel,
                                    )
                                  }
                                >
                                  {option.label}
                                </div>
                              ))
                            ) : (
                              <p className="move-todo-parent-no-results">
                                No matching todos.
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="dialog-actions">
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => setMoveTodoDialog(null)}
                >
                  Cancel
                </button>
                <button
                  className="button button-primary"
                  type="submit"
                  disabled={
                    moveTodoDialog.parentId === (moveTodoSource.parentId ?? null)
                  }
                >
                  Move todo
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {deleteConfirmation && (
        <div
          className="dialog-backdrop delete-confirmation-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setDeleteConfirmation(null);
            }
          }}
        >
          <section
            ref={deleteDialogRef}
            className="add-dialog delete-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-dialog-title"
            aria-describedby="delete-dialog-description"
          >
            <div className="dialog-heading">
              <div>
                <p className="dialog-eyebrow">CONFIRM DELETION</p>
                <h2 id="delete-dialog-title">
                  {deleteConfirmation.kind === "tag"
                    ? "Delete this tag?"
                    : "Delete this todo?"}
                </h2>
              </div>
              <button
                className="dialog-close"
                type="button"
                onClick={() => setDeleteConfirmation(null)}
                aria-label="Cancel deletion"
              >
                ×
              </button>
            </div>
            <p className="delete-confirmation-copy" id="delete-dialog-description">
              {deleteConfirmation.kind === "tag" ? (
                <>
                  The tag &quot;{deleteConfirmation.tagText}&quot; will be
                  deleted and removed from all todos. This action cannot be
                  undone.
                </>
              ) : (
                <>
                  {deleteConfirmation.descendantCount > 0
                    ? `"${deleteConfirmation.todoText}" and ${deleteConfirmation.descendantCount} ${
                        deleteConfirmation.descendantCount === 1
                          ? "subtodo"
                          : "subtodos"
                      } will be permanently deleted.`
                    : `"${deleteConfirmation.todoText}" will be permanently deleted.`}{" "}
                  This action cannot be undone.
                </>
              )}
            </p>
            <div className="dialog-actions">
              <button
                ref={deleteCancelButtonRef}
                className="button button-secondary"
                type="button"
                onClick={() => setDeleteConfirmation(null)}
              >
                Cancel
              </button>
              <button
                className="button button-danger"
                type="button"
                onClick={
                  deleteConfirmation.kind === "tag"
                    ? confirmTagDeletion
                    : confirmTodoDeletion
                }
              >
                Delete {deleteConfirmation.kind}
              </button>
            </div>
          </section>
        </div>
      )}

      {isTagDialogOpen && (
        <div
          className="dialog-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setIsTagDialogOpen(false);
            }
          }}
        >
          <section
            className="add-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tag-dialog-title"
          >
            <div className="dialog-heading">
              <div>
                <p className="dialog-eyebrow">TODO TAGS</p>
                <h2 id="tag-dialog-title">
                  {editingTagId ? "Edit tag" : "Add a tag"}
                </h2>
              </div>
              <button
                className="dialog-close"
                type="button"
                onClick={() => setIsTagDialogOpen(false)}
                aria-label="Close dialog"
              >
                ×
              </button>
            </div>
            <form className="dialog-form tag-form" onSubmit={saveTag}>
              <label htmlFor="tag-name">
                {editingTagId ? "Edit tag" : "Tag name"}
              </label>
              <div className="tag-create-fields">
                <input
                  ref={tagInputRef}
                  key={editingTagId ?? "new-tag"}
                  id="tag-name"
                  type="text"
                  defaultValue={tagText}
                  placeholder={editingTagId ? "Tag name" : "e.g. Important"}
                  maxLength={36}
                  required
                />
                <label className="tag-color-control">
                  <span>Color</span>
                  <input
                    type="color"
                    value={tagColor}
                    onChange={(event) => setTagColor(event.target.value)}
                    aria-label="Tag color"
                  />
                </label>
              </div>
              <div className="dialog-actions">
                {editingTagId && (
                  <button
                    className="button button-secondary"
                    type="button"
                    onClick={() => {
                      setEditingTagId(null);
                      setTagText("");
                      setTagColor("#536bea");
                    }}
                  >
                    Cancel edit
                  </button>
                )}
                <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => setIsTagDialogOpen(false)}
                >
                  Cancel
                </button>
                <button
                  className="button button-primary"
                  type="submit"
                >
                  {editingTagId ? "Save changes" : "Save tag"}
                </button>
              </div>
              {tags.length > 0 && (
                <div className="existing-tags">
                  <span>Saved tags</span>
                  <ul className="saved-tag-list">
                    {tags.map((tag, index) => (
                      <li
                        className="saved-tag-item"
                        data-saved-tag-id={tag.id}
                        key={tag.id}
                      >
                        <span
                          className="todo-tag"
                          style={{
                            backgroundColor: tag.color,
                            color: getTagTextColor(tag.color),
                          }}
                        >
                          {tag.text}
                        </span>
                        <div className="saved-tag-actions">
                          <button
                            className="saved-tag-action"
                            type="button"
                            disabled={index === 0}
                            onClick={() => moveTag(tag.id, -1)}
                            aria-label={`Move tag ${tag.text} up`}
                            title="Move up"
                          >
                            <svg viewBox="0 0 20 20" aria-hidden="true">
                              <path d="m5 12 5-5 5 5" />
                            </svg>
                          </button>
                          <button
                            className="saved-tag-action"
                            type="button"
                            disabled={index === tags.length - 1}
                            onClick={() => moveTag(tag.id, 1)}
                            aria-label={`Move tag ${tag.text} down`}
                            title="Move down"
                          >
                            <svg viewBox="0 0 20 20" aria-hidden="true">
                              <path d="m5 8 5 5 5-5" />
                            </svg>
                          </button>
                          <button
                            className="saved-tag-action"
                            type="button"
                            onClick={() => editTag(tag)}
                            aria-label={`Edit tag ${tag.text}`}
                            title={`Edit ${tag.text}`}
                          >
                            <svg viewBox="0 0 20 20" aria-hidden="true">
                              <path d="m12.5 4.5 3 3M4 16l3.5-.7L16 6.8 13.2 4 4.7 12.5 4 16Z" />
                            </svg>
                          </button>
                          <button
                            className="saved-tag-action saved-tag-delete"
                            type="button"
                            onClick={() => requestTagDeletion(tag)}
                            aria-label={`Delete tag ${tag.text}`}
                            title={`Delete ${tag.text}`}
                          >
                            <svg viewBox="0 0 20 20" aria-hidden="true">
                              <path d="M4.5 6h11m-9.5 0 .6 10h5.8l.6-10M8 6V4h4v2m-3 3v4m2-4v4" />
                            </svg>
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </form>
          </section>
        </div>
      )}
    </div>
  );
}

export default App;
