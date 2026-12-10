import { branchRootKey } from "../../domain/access.ts";
import {
  memo,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
  type Ref,
} from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  ConnectionMode,
  Panel,
  useReactFlow,
  useStore,
  type Connection as FlowConnection,
} from "@xyflow/react";
import {
  ArrowLeftRight,
  ChartNoAxesGantt,
  Maximize2,
  Scan,
  Plus,
  GitBranch,
  Share2,
  Link2,
  RotateCcw,
  Settings,
  Download,
  Upload,
  TreeDeciduous,
  MoveHorizontal,
  Undo2,
} from "lucide-react";
import {
  archiveConnections,
  ancestorFanSlots,
  fullName,
  safeUrl,
  type Family,
  type ArchiveUser,
  type GraphConnection,
  type LayoutPerson,
  type TreeMode,
  type TreeColorScheme,
} from "../../domain";
import { archiveContextAt } from "../../domain/archive-context.ts";
import { mediaPreview } from "../../domain/media-preview.ts";
import { familyNeighbors } from "../../domain/family-neighborhood.ts";
import { assistantProjectionPeople, assistantVisiblePeople, type AssistantTreeFilter } from "../../domain/research-tree-view.ts";
import type { ResearchTreeViewContext } from "../../shared/research-protocol.ts";
export type { AssistantTreeFilter } from "../../domain/research-tree-view.ts";
import { PersonNode, TreeActions, type PersonNodeType } from "./person-node";
import { TreePublicationProvider } from "./tree-publication-provider";
import { DistantPortraits } from "./distant-portraits";
import { TreeGpuScene } from "./tree-gpu-scene";
import { GpuPortraitCache } from "./gpu-portrait-cache";
import { Spatial } from "../../domain/edge-routing";
import { useLongPress } from "./use-long-press";
import { hitDistantScene } from "./distant-scene-hit";
import { useMiddlePersonAnchor } from "./use-middle-person-anchor";
import { createPersonRelationLabels, kinshipLabelKey } from "./person-relation-label";
import { useTouchZoom } from "../../hooks/useTouchZoom";
import { useCtrlWheelZoom } from "../../hooks/useCtrlWheelZoom";
import { HouseholdNode, type HouseholdNodeType } from "./household-node";
import {
  RelationshipEdge,
  type RelationshipEdgeType,
} from "./relationship-edge";
import { HorizontalTimeline } from "./horizontal-timeline";
import { useNarrowScreen } from "../../hooks/useNarrowScreen";
import { useDesktopEditing } from "../../hooks/useDesktopEditing";
import { useFamilyView } from "./use-family-view";
import { useTreeViewState } from "./use-tree-view-state";
import { useTreeCameraNavigation } from "./use-tree-camera-navigation.ts";
import { treeViewPolicy, treeViewPresentation } from "../../domain/tree-view-policy.ts";
import type { RemoteTreeFragment } from "../../shared/tree-fragment.ts";
import { useTreeFragment } from "./use-tree-fragment";
import "../../styles/tree-fragments.css";
import { generationScope } from "../../domain/tree-generation-scope";
import { createCrossingPathCache, crossingZoomBucket } from "../../domain/route-crossings";
import type { TreeGenerationLimits } from "../../domain/tree-preferences";
import { useTreeLayout } from "./use-tree-layout";
import { useTreeLayoutOrigin } from "./use-tree-layout-origin";
import { treeMotionOrigins } from "./tree-motion-origins";
import { useTreeOptimization } from "./use-tree-optimization";
import { useManualTreeLayout } from "./use-manual-tree-layout";
import type { TreeOptimizationGoal } from "../../domain/optimize-tree-layout";
import { useDepthTree } from "./use-depth-tree";
import { TreeDepthLayers, type DepthSceneHandle } from "./tree-depth-layers";
import { FamilyViewTools } from "./family-view-tools";
import "../../styles/family-view.css";
import { useTreeFullscreen } from "./use-tree-fullscreen";
import { MemberPreviewExit } from "../member-preview-exit";
import { ArchiveSummary } from "../archive-summary";
import { relativeAtHandle } from "../../domain/tree-interactions";
import { applyTreeEdgePermissions, prepareTreeEdges } from "./tree-edge-adapter";
import { buildTreeNodeModel } from "./tree-node-model";
import { treeRenderFamilyKey } from "./tree-render-family";
import { TreeCameraTools } from "./tree-camera-tools";
import { fitTreeNodes, MIN_TREE_ZOOM, type TreeFitOptions } from "./tree-camera-fit";
import { TreeEdgeChoices } from "./tree-edge-choices";
import {
  TREE_LAYOUT_TRANSITION_MS,
  treeGrowthCanvasStyle,
  treeGrowthDelays,
  treeGrowthDuration,
  treeGrowthInputKey,
} from "./tree-growth";
import { TreeCreateAt, type TreeCreateAtDraft } from "./tree-create-at";
import { PERSON_FOCUS_ZOOM, useTreeCameraState } from "./use-tree-camera-state";
import { familySpotlight } from "./family-spotlight";
import { FanChart } from "./fan-chart";
import { captureFanMorphSources, runFanMorph, type FanMorphSource } from "./fan-morph";
import { useTreeGrowthInputLock } from "./use-tree-growth-input-lock";
import { useEdgePan } from "./use-edge-pan";
import { treeNodeSize } from "../../domain/tree-layout-constants";
import {
  treeExportPeople,
  type TreeExportScope,
} from "../../domain/tree-export-selection";

export type ConnectionDraft = {
  from: string;
  to: string;
  type: GraphConnection["type"];
  original?: GraphConnection;
  note?: string;
    sources?: GraphConnection["sources"];
    confidence?: GraphConnection["confidence"];
  twinKind?: GraphConnection["twinKind"];
  hint?: string;
};
const emptyFlowNodes: (PersonNodeType | HouseholdNodeType)[] = [];
const emptyFlowEdges: RelationshipEdgeType[] = [];
export type TreeFocus = {
  ids: string[];
  token: number;
  purpose?: "family";
  groupId?: string;
  /** Explicit navigation from another section may move the generation window. */
  reanchor?: boolean;
  /** Navigation to a hidden calendar person opens the full permitted tree. */
  wholeTree?: boolean;
};
export type TreeCanvasHandle = {
  getViewContext: () => ResearchTreeViewContext;
  optimizeLayout: (goal?: TreeOptimizationGoal) => Promise<string>;
  recalculateLayout: () => Promise<string>;
  setManualLayout: (enabled: boolean) => string;
  visiblePersonIds: (signal?: AbortSignal) => Promise<string[]>;
  exportPdf: (signal?: AbortSignal, scope?: TreeExportScope, anchorId?: string, generations?: number,
    onProgress?: (message: string) => void) => Promise<void>;
};
type Props = {
  onPreferences?: () => void;
  onExport?: () => void;
  onImport?: () => void;
  onRename?: () => void;
  onAddSelf?: () => void;
  comparisonAction?: ReactNode;
  restricted?: boolean;
  covered?: boolean;
  onShare?: (anchorId: string, personIds: string[]) => void;
  onChronicle?: () => void;
  onPublishPerson?: (personId: string) => void;
  publicationUpdate?: { personId: string; published: boolean; archiveId: string | null } | null;
  family: Family;
  user: ArchiveUser | null;
  canEdit: boolean;
  allowDragConnect?: boolean;
  busy: boolean;
  reverse: boolean;
  colorScheme?: TreeColorScheme;
  presentation?: "flat" | "depth";
  kinshipReferenceId?: string;
  generationLimits?: TreeGenerationLimits | null;
  fragmentThreshold?: number;
  remoteFragment?: RemoteTreeFragment;
  onGenerationAnchor?: (id: string) => Promise<void>;
  onResetGenerations?: () => Promise<void>;
  selected: string[];
  selectedEdge?: string;
  onChoose: (id: string, additive?: boolean) => void;
  onSelectOnly: (id: string) => void;
  onEdge: (edge: GraphConnection) => void;
  onConnect: (draft: ConnectionDraft) => void;
  onClear: () => void;
  onAdd: () => void;
  onAddRelative: (id: string, type: "parent" | "child" | "spouse") => void;
  onLink: () => void;
  focus: TreeFocus | null;
  assistantFilter?: AssistantTreeFilter | null;
  onClearAssistantFilter?: () => void;
  zoomRequest?: { token: number; direction: "in" | "out" };
  preview: ConnectionDraft | null;
  query: string;
  highlighted: string[];
  spotlight?: string[];
  onIntroComplete?: () => void;
  skipInitialGrowth?: boolean;
  animateOnLoad?: boolean;
  onGrowthChange?: (active: boolean) => void;
  onModeChange?: (mode: TreeMode) => void;
};
const nodeTypes = { person: PersonNode, household: HouseholdNode },
  edgeTypes = { relationship: RelationshipEdge };
const GPU_SCENE_MIN_NODES = 250;
const Canvas = forwardRef<TreeCanvasHandle, Props>(function Canvas(
  props,
  exportRef,
) {
  const narrow = useNarrowScreen();
  const desktopEditing = useDesktopEditing();
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = container.current;
    const preventTextSelection = (event: Event) => {
      if (
        !(event.target as Element).closest(
          "input, textarea, [contenteditable='true']",
        )
      )
        event.preventDefault();
    };
    node?.addEventListener("selectstart", preventTextSelection);
    return () => node?.removeEventListener("selectstart", preventTextSelection);
  }, []);
  const screen = useTreeFullscreen(container);
  const lastPaneTap = useRef({ time: 0, x: 0, y: 0 });
  const [createAt, setCreateAt] = useState<TreeCreateAtDraft | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!contextMenu) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target as Element)?.closest(".tree-context-menu"))
        setContextMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setContextMenu(null);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [contextMenu]);
  useEffect(() => {
    if (!createAt) return;
    const dismiss = (event: PointerEvent) => {
      if (!(event.target as Element)?.closest(".tree-create-at"))
        setCreateAt(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCreateAt(null);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [createAt]);
  const {
    family,
    user,
    selected,
    reverse,
    onChoose,
    onSelectOnly,
    onEdge,
    onConnect,
    focus,
  } = props;
  // Detail pages hydrate the live archive without changing its visible graph.
  // Retain render inputs until a graph/card field changes.
  const renderFamilyKey = useMemo(
    () => treeRenderFamilyKey(family),
    [family],
  );
  const renderFamily = useMemo(() => JSON.parse(renderFamilyKey) as Family, [renderFamilyKey]);
  const depthPeople = useMemo(() => new Map(renderFamily.people.map((person) => [person.id, person])), [renderFamily.people]);
  const currentPeople = useMemo(() => new Map(family.people.map((person) => [person.id, person])), [family.people]);
  // Comparing two people can return fresh arrays for an unchanged kinship path.
  const highlightedKey = JSON.stringify(props.highlighted);
  const highlighted = useMemo(() => JSON.parse(highlightedKey) as string[], [highlightedKey]);
  const spotlightKey = JSON.stringify(props.spotlight || []);
  const spotlight = useMemo(() => JSON.parse(spotlightKey) as string[], [spotlightKey]);
  const { mode, setMode, fanAnchor, setFanAnchor, reanchorFan, depthUnavailable, onDepthUnavailable,
    preparing: preparingView, prepare: prepareViewTransition } = useTreeViewState(props.presentation);
  type ViewIntent = { kind: "mode"; mode: TreeMode } |
    { kind: "family" | "common" | "fan"; anchorId: string | null };
  const [preparedView, setPreparedView] = useState<{
    intent: ViewIntent; isCurrent: () => boolean;
  } | null>(null);
  const layoutMode: TreeMode = mode === "timeline" ? "generations" : mode;
  const gpuArchiveContext = typeof window === "undefined" ? null :
    archiveContextAt(window.location.pathname);
  const gpuSharedToken = typeof window === "undefined" ? null :
    /^\/s\/([A-Za-z0-9_-]{43})$/.exec(
      gpuArchiveContext?.innerPath || window.location.pathname,
    )?.[1] || null;
  // Person routes share the archive snapshot; account, share grant and read policy isolate caches.
  const gpuScope = JSON.stringify([
    gpuArchiveContext?.id || "default", gpuSharedToken,
    user?.id || null, user?.role || null, user?.treeAccess || null, branchRootKey(user?.branchRootIds),
    user?.personId || null, user?.fullAccess ?? null,
    user?.platformAdmin ?? null, user?.approved ?? null,
    props.restricted ?? false,
  ]);
  const { restoreViewport, branchAnchor, returnTarget, returnToPerson, captureBranch,
    clearReturnTarget, clearRestoreViewport, clearBranchAnchor, clearNavigation,
    rememberFanReturn, clearFanReturn, leaveFan, canRestoreFan } = useTreeCameraNavigation(gpuScope);
  const [fanRevealing, setFanRevealing] = useState(false);
  const fanMorphSources = useRef<FanMorphSource[]>([]);
  const activeFanAnchor =
    fanAnchor && family.people.some((person) => person.id === fanAnchor)
      ? fanAnchor
      : null;
  const lastFanNavigationFocus = useRef(focus?.token || -1);
  useEffect(() => {
    if (!focus || focus.wholeTree || focus.purpose === "family" || focus.ids.length !== 1) return;
    if (!activeFanAnchor) {
      lastFanNavigationFocus.current = focus.token;
      return;
    }
    if (focus.token === lastFanNavigationFocus.current) return;
    lastFanNavigationFocus.current = focus.token;
    const next = focus.ids[0];
    if (!family.people.some((person) => person.id === next)) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setFanRevealing(false);
      reanchorFan(next, activeFanAnchor);
    });
    return () => {
      active = false;
    };
  }, [activeFanAnchor, family.people, focus, reanchorFan]);
  const lastFullNavigation = useRef<number | null>(null);
  useEffect(() => {
    if (!focus?.wholeTree || lastFullNavigation.current === focus.token) return;
    lastFullNavigation.current = focus.token;
    setFanRevealing(false);
    setFanAnchor(null);
    clearFanReturn();
    clearNavigation();
  }, [focus, setFanAnchor, clearFanReturn, clearNavigation]);
  const [growing, setGrowing] = useState(() => family.people.length > 0 && !props.skipInitialGrowth && props.animateOnLoad !== false && props.presentation !== "depth");
  useEffect(() => {
    if (!activeFanAnchor || !fanRevealing) return;
    const element = container.current;
    if (!element) {
      setFanRevealing(false);
      return;
    }
    let active = true;
    const controller = new AbortController();
    void runFanMorph(element, fanMorphSources.current, controller.signal).finally(() => {
      if (!active) return;
      fanMorphSources.current = [];
      setFanRevealing(false);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [activeFanAnchor, fanRevealing]);
  const [initialCameraReady, setInitialCameraReady] = useState(false);
  const presentationPolicy = treeViewPresentation({ mode, fanAnchor: activeFanAnchor,
    presentation: props.presentation, depthUnavailable });
  const { depthEnabled, timelineActive, flatTree } = presentationPolicy;
  const [manualCameraOverride, setManualCameraOverride] = useState(false);
  const [introCameraFinished, setIntroCameraFinished] = useState(false);
  const introMoving =
    !depthEnabled && !growing && initialCameraReady && !introCameraFinished &&
    !!user?.personId && !props.skipInitialGrowth && !focus &&
    !selected.length && !manualCameraOverride;
  const canvasWidth = useStore((state) => state.width);
  const canvasHeight = useStore((state) => state.height);
  const distantZoom = useStore((state) => state.transform[2] < 0.18);
  const crossingZoom = useStore((state) => crossingZoomBucket(state.transform[2]));
  const [growthStarted, setGrowthStarted] = useState(false);
  const [growthRevealed, setGrowthRevealed] = useState(false);
  const markInitialCameraReady = useCallback(
    () => setInitialCameraReady(true),
    [],
  );
  const growthPreparing = growing && family.people.length > 0 && !growthRevealed;
  const growthActive = growing && growthStarted;
  const growthLocked = growthPreparing || growthActive;
  // A click before the first fitView completes would be overwritten by that
  // initial camera placement, especially with reduced motion / a slow layout.
  const cameraLocked =
    (!initialCameraReady && family.people.length > 0) || growthLocked || introMoving;
  const canvasInputLocked = flatTree && cameraLocked;
  const onGrowthChange = props.onGrowthChange;
  useLayoutEffect(() => {
    if (growthLocked) {
      onGrowthChange?.(true);
      return;
    }
    // Let React Flow commit the final growth frame before opening an inspector
    // (and potentially resizing the viewport during the personal camera move).
    const frame = requestAnimationFrame(() => onGrowthChange?.(false));
    return () => cancelAnimationFrame(frame);
  }, [growthLocked, onGrowthChange]);
  // Timeline has its own scroll controls and does not wait for the hidden
  // React Flow camera to finish its initial positioning.
  useTreeGrowthInputLock(container, canvasInputLocked, !growthLocked);
  useEffect(() => {
    if (!growthActive || growthRevealed) return;
    // Let the browser apply the first animation frame while the viewport is
    // still hidden. Revealing it in the same frame can briefly paint cards at
    // their final positions before delayed animations take effect.
    const frame = requestAnimationFrame(() => setGrowthRevealed(true));
    return () => cancelAnimationFrame(frame);
  }, [growthActive, growthRevealed]);
  const introHandled = useRef(false);
  const introComplete = useRef(props.onIntroComplete);
  useEffect(() => {
    introComplete.current = props.onIntroComplete;
  }, [props.onIntroComplete]);
  const [layoutSettling, setLayoutSettling] = useState(false);
  const settledLayout = useRef("");
  const settledScope = useRef("");
  const settledNodes = useRef<Array<PersonNodeType | HouseholdNodeType>>([]);
  const settledEdges = useRef<RelationshipEdgeType[]>([]);
  const layoutTimer = useRef<number | null>(null);
  const [layoutTransition, setLayoutTransition] = useState<{
    scope: string;
    enteringNodes: ReadonlySet<string>;
    origins: ReadonlyMap<string, { x: number; y: number }>;
    exitingNodes: Array<PersonNodeType | HouseholdNodeType>;
    exitingEdges: RelationshipEdgeType[];
  } | null>(null);
  const [extraVisible, setExtraVisible] = useState(false);
  const [edgeChoices, setEdgeChoices] = useState<GraphConnection[]>([]);
  const choiceClose = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!edgeChoices.length) return;
    const previous = document.activeElement;
    choiceClose.current?.focus();
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setEdgeChoices([]);
    };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus();
    };
  }, [edgeChoices.length]);
  const familyView = useFamilyView(
    renderFamily,
    selected,
    highlighted,
    focus,
    props.preview,
  );
  const showAllBranches = familyView.showAll;
  const filterToken = props.assistantFilter?.token;
  const preservingFilter = !!props.assistantFilter?.preserveView;
  const replacingFilter = !!props.assistantFilter && "ids" in props.assistantFilter;
  const viewPolicy = treeViewPolicy({ ...presentationPolicy, familyMode: familyView.mode,
    replacingFilter, preview: !!props.preview });
  useEffect(() => {
    if (filterToken) {
      // An explicit projection replaces the intro, including a zero-card
      // result that has no animation frame to release the input lock.
      setGrowing(false);
      setIntroCameraFinished(true);
      if (!preservingFilter) {
        showAllBranches();
        setFanAnchor(null);
      }
    }
  }, [filterToken, showAllBranches, preservingFilter, setFanAnchor]);
  const { anchor: familyRoot, collapsed, toggle: toggleView } = familyView;
  const generationLimitsKey = JSON.stringify(
    props.generationLimits ? [
      props.generationLimits.anchorId,
      props.generationLimits.ancestors,
      props.generationLimits.descendants,
      props.generationLimits.collateral,
    ] : null,
  );
  const previousGenerationLimits = useRef({
    key: generationLimitsKey,
    anchorId: props.generationLimits?.anchorId,
  });
  const scopeFocusToken = useRef(0);
  const [scopeFocus, setScopeFocus] = useState<{
    id: string;
    token: number;
    previousFocusToken: number | null;
  } | null>(null);
  const activeScopeFocus = scopeFocus?.previousFocusToken === (focus?.token ?? null)
    ? scopeFocus : null;
  // All person-based views consume the same one-shot scope navigation. Ordinary
  // profile selection is not a focus request and must not move the 3D camera.
  const effectivePersonFocus = useMemo(() => activeScopeFocus
    ? { ids: [activeScopeFocus.id], token: activeScopeFocus.token }
    : focus, [activeScopeFocus, focus]);
  const generationRange = useMemo(
    () => props.generationLimits
      ? generationScope(
          familyNeighbors({ people: renderFamily.people, links: renderFamily.links }),
          props.generationLimits,
        )
      : null,
    [renderFamily.people, renderFamily.links, props.generationLimits],
  );
  const generationVisible = useMemo(() => {
    if (!generationRange) return familyView.visible;
    return new Set([...familyView.visible].filter((id) => generationRange.has(id)));
  }, [generationRange, familyView.visible]);
  const policyVisible = useMemo(() => {
    // Calculate the same fragment before subtracting excluded people. Otherwise
    // hiding its anchor can reopen distant relatives and reset branch navigation.
    return assistantProjectionPeople(generationVisible, props.assistantFilter);
  }, [generationVisible, props.assistantFilter]);
  const fragment = useTreeFragment({
    family: renderFamily, allowed: policyVisible, threshold: props.fragmentThreshold,
    preferredAnchor: props.generationLimits?.anchorId || familyRoot || user?.personId || familyView.defaultAnchor || undefined,
    limits: props.generationLimits,
    enabled: viewPolicy.fragmentEnabled,
    remoteFragment: props.remoteFragment,
    filter: props.assistantFilter,
    scopeKey: JSON.stringify([typeof window === "undefined" ? null : archiveContextAt(window.location.pathname)?.id, user?.id, user?.role, user?.treeAccess, user?.personId, branchRootKey(user?.branchRootIds)]),
    focus: effectivePersonFocus,
  });
  const { expand: expandFragment } = fragment;
  const root = fragment.active ? fragment.anchorId : familyRoot;
  const scopedVisible = useMemo(() => assistantVisiblePeople(renderFamily.people, fragment.visible, props.assistantFilter),
    [renderFamily.people, fragment.visible, props.assistantFilter]);
  const fanFamily = useMemo(() => {
    if (!props.assistantFilter) return family;
    const included = assistantVisiblePeople(family.people, new Set(family.people.map(person => person.id)), props.assistantFilter);
    return { ...family, people: family.people.filter(person => included.has(person.id)) };
  }, [family, props.assistantFilter]);
  const depth = useDepthTree(renderFamily, scopedVisible, depthEnabled,
    fragment.active ? fragment.anchorId : props.generationLimits?.anchorId || selected[0] || props.kinshipReferenceId || user?.personId || familyView.defaultAnchor || undefined,
    fragment.focus || effectivePersonFocus);
  const previousDepthEnabled = useRef(depthEnabled);
  const lastDepthAnchor = useRef(depth.anchorId);
  useEffect(() => {
    const entering = depthEnabled && !previousDepthEnabled.current;
    const leaving = !depthEnabled && previousDepthEnabled.current;
    previousDepthEnabled.current = depthEnabled;
    if (depthEnabled) lastDepthAnchor.current = depth.anchorId;
    if (leaving) {
      clearRestoreViewport();
      returnToPerson(lastDepthAnchor.current);
      return;
    }
    if (!depthEnabled || !initialCameraReady || (!entering && introCameraFinished && !growing)) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setGrowing(false);
      setIntroCameraFinished(true);
      setManualCameraOverride(true);
      if (entering) returnToPerson(depth.anchorId);
    });
    return () => { active = false; };
  }, [depthEnabled, depth.anchorId, growing, initialCameraReady, returnToPerson,
    clearRestoreViewport, introCameraFinished]);
  const visible = depthEnabled ? scopedVisible : depth.front;
  const timelinePeople = useMemo(
    () => family.people.filter((person) => visible.has(person.id)),
    [family.people, visible],
  );
  const flow = useReactFlow<
    PersonNodeType | HouseholdNodeType,
    RelationshipEdgeType
  >();
  const edgePan = useEdgePan(
    flow,
    flatTree && !cameraLocked,
  );
  const lastAssistantZoom = useRef(0);
  const researchViewToken = props.assistantFilter?.preserveView
    ? props.assistantFilter.viewToken : props.assistantFilter?.token;
  const context = researchViewToken
    ? `${mode}:research:${researchViewToken}:portrait`
    : `${mode}:${depthEnabled ? "depth" : "flat"}:${familyView.mode}:${root || "all"}:portrait`;
  useTouchZoom(container, flow, flatTree && !cameraLocked && !screen.fullscreen);
  useCtrlWheelZoom(container, flow, flatTree && !cameraLocked);
  const layoutAccessScope = user ? JSON.stringify([
    archiveContextAt(window.location.pathname)?.id || "default", user.id, user.role, user.treeAccess, user.personId, branchRootKey(user.branchRootIds),
  ]) : null;
  const { geometry: rawGeometry, renderVisible, ready, problem, layoutBusy: calculatingLayout, layoutKey: originalLayoutKey, updateKind, loadingPhase } =
    useTreeLayout(
      renderFamily,
      visible,
      layoutMode,
      reverse,
      layoutAccessScope,
      `${context}:${generationLimitsKey}`,
    );
  const originalGeometry = useTreeLayoutOrigin(rawGeometry, ready,
    `${context}:${generationLimitsKey}`, gpuScope,
    props.generationLimits?.anchorId || root || activeScopeFocus?.id || selected[0] || user?.personId, branchAnchor);
  const { geometry: optimizedGeometry, optimize, recalculate, busy: optimizingLayout, layoutKey } = useTreeOptimization(
    originalGeometry, originalLayoutKey, renderFamily, renderVisible, ready,
  );
  const manualAvailable = desktopEditing && flatTree && !activeFanAnchor && ready && !cameraLocked &&
    !calculatingLayout && !optimizingLayout && !preparingView && !layoutSettling;
  const manual = useManualTreeLayout(optimizedGeometry, layoutKey, manualAvailable,
    renderFamily.links || [], () => flow.getViewport().zoom, (id: string) => {
      setManualCameraOverride(true);
      void flow.setViewport(flow.getViewport(), { duration: 0 });
      if (gpuActive) setGpuFocused(id);
    }, (x: number, y: number): string | undefined => gpuActive ? gpuPersonAt(x, y)?.id : undefined);
  const geometry = manual.geometry;
  const setManualLayoutEnabled = manual.setEnabled;
  const layoutBusy = calculatingLayout || optimizingLayout || preparingView;
  const currentRecalculation = useRef(recalculate);
  useLayoutEffect(() => {
    currentRecalculation.current = () => {
      if (mode !== "generations" || activeFanAnchor || depthEnabled)
        return Promise.reject(new Error("Откройте обычное 2D-древо для пересчёта расположения."));
      if (cameraLocked || layoutBusy) return Promise.reject(new Error("Дождитесь отрисовки древа."));
      return recalculate();
    };
  }, [recalculate, mode, activeFanAnchor, depthEnabled, cameraLocked, layoutBusy]);
  const nodeWidth = geometry?.nodeSize?.width ?? treeNodeSize().width;
  const nodeHeight = geometry?.nodeSize?.height ?? treeNodeSize().height;
  useEffect(() => {
    const request = props.zoomRequest;
    if (
      !request?.token ||
      request.token === lastAssistantZoom.current ||
      !ready ||
      !initialCameraReady ||
      !introCameraFinished ||
      growing
    )
      return;
    lastAssistantZoom.current = request.token;
    const duration = window.matchMedia("(prefers-reduced-motion: reduce)")
      .matches
      ? 0
      : 320;
    if (depthEnabled && depthCameraRef.current) depthCameraRef.current.zoom(request.direction === "in" ? 1 : -1);
    else if (request.direction === "in") void flow.zoomIn({ duration });
    else void flow.zoomOut({ duration });
  }, [
    flow,
    depthEnabled,
    props.zoomRequest,
    ready,
    initialCameraReady,
    introCameraFinished,
    growing,
  ]);
  const spotlightNodes = useMemo(
    () =>
      geometry && focus?.purpose === "family" && focus.groupId
        ? familySpotlight(geometry, focus.groupId, focus.ids)
        : null,
    [geometry, focus],
  );
  const cameraFocus = useMemo(
    () =>
      focus?.purpose === "family" && spotlightNodes?.length
        ? { ...focus, ids: spotlightNodes }
        : focus,
    [focus, spotlightNodes],
  );
  const progressiveIntroRequested = growing && renderVisible.size >= 500 &&
    (distantZoom || !initialCameraReady) && !extraVisible && !activeFanAnchor && mode !== "timeline";
  const growthInputKey = useMemo(
    () => treeGrowthInputKey(depthEnabled
      ? renderFamily.people.filter((person) => visible.has(person.id))
      : renderFamily.people),
    [renderFamily.people, depthEnabled, visible],
  );
  const growthPeople = useMemo(
    () => JSON.parse(growthInputKey) as LayoutPerson[],
    [growthInputKey],
  );
  const growthMinimumBudget = progressiveIntroRequested && renderVisible.size >= 2500 ? 2200 : 0;
  // Detail pages replace person objects without changing the timing facts.
  // Keep the same schedule so they cannot restart the introduction's timer.
  const growthDelays = useMemo(
    () => treeGrowthDelays(growthPeople, growthMinimumBudget),
    [growthPeople, growthMinimumBudget],
  );
  const growthCanvasStyle = useMemo(
    () => treeGrowthCanvasStyle(growthDelays),
    [growthDelays],
  );
  const nodeModel = useMemo(
    () =>
      buildTreeNodeModel({
        family: renderFamily,
        geometry,
        mode: layoutMode,
        visible: renderVisible,
        selected,
        collapsed,
        root:
          (fragment.active || familyView.mode === "family") && !replacingFilter ? root : null,
        fragmentActive: fragment.active,
        hidden: fragment.active ? fragment.hidden : familyView.hidden,
        expanded: fragment.active ? fragment.expanded : familyView.expanded,
        query: props.query,
        spotlight: new Set(depthEnabled ? [...spotlight, depth.anchorId] : spotlight),
        spotlightOccurrences: spotlightNodes
          ? new Set(spotlightNodes)
          : undefined,
        growthDelays,
      }),
    [
      renderFamily,
      geometry,
      layoutMode,
      renderVisible,
      selected,
      collapsed,
      root,
      replacingFilter,
      familyView.mode,
      familyView.hidden,
      familyView.expanded,
      fragment.active,
      fragment.hidden,
      fragment.expanded,
      props.query,
      spotlight,
      depthEnabled,
      depth.anchorId,
      spotlightNodes,
      growthDelays,
    ],
  );
  const {
    positions,
    occurrencePeople,
    personOccurrences,
    peopleMap,
    nodes,
    displayNodes,
    maxGrowthDelay,
  } = nodeModel;
  const generationAnchor = props.generationLimits
    ? peopleMap.get(props.generationLimits.anchorId)
    : undefined;
  const shareAnchorId = [!activeFanAnchor ? generationAnchor?.id : undefined, root]
    .find((id): id is string => !!id && visible.has(id));
  const depthCameraRef = useRef<DepthSceneHandle | null>(null);
  const [depthToolbarHost, setDepthToolbarHost] = useState<HTMLDivElement | null>(null);
  const cameraModel = useRef({ nodes: displayNodes, personOccurrences });
  useLayoutEffect(() => {
    cameraModel.current = { nodes: displayNodes, personOccurrences };
  }, [displayNodes, personOccurrences]);
  const fitTree = useCallback((options?: TreeFitOptions) => depthCameraRef.current?.fit(options) || fitTreeNodes(
    flow, cameraModel.current.nodes, { width: canvasWidth, height: canvasHeight },
    options, cameraModel.current.personOccurrences,
  ), [flow, canvasWidth, canvasHeight]);
  useEffect(() => {
    const previous = previousGenerationLimits.current;
    if (previous.key === generationLimitsKey) return;
    const anchorId = props.generationLimits?.anchorId || previous.anchorId;
    previousGenerationLimits.current = {
      key: generationLimitsKey,
      anchorId: props.generationLimits?.anchorId,
    };
    if (!anchorId || !visible.has(anchorId)) return;
    // A notification can remove generation limits while asking to reveal a
    // different person. Never let the old generation anchor steal its flight.
    if (focus?.wholeTree && !props.generationLimits) {
      setScopeFocus(null);
      return;
    }
    // Stop the previous flight; the new request waits for current Worker geometry.
    introHandled.current = true;
    setGrowing(false);
    setIntroCameraFinished(true);
    setManualCameraOverride(true);
    clearNavigation();
    void flow.setViewport(flow.getViewport(), { duration: 0 });
    scopeFocusToken.current += 1;
    setScopeFocus({
      id: anchorId,
      // Explicit navigation uses positive tokens; -1 is the camera's sentinel.
      token: -scopeFocusToken.current - 1,
      previousFocusToken: focus?.token ?? null,
    });
  }, [generationLimitsKey, props.generationLimits, visible, focus?.token, focus?.wholeTree, flow, clearNavigation]);
  useEffect(() => {
    setScopeFocus((current) => current && current.previousFocusToken !== (focus?.token ?? null)
      ? null : current);
  }, [focus?.token]);
  const scopeOccurrence = activeScopeFocus
    ? personOccurrences.get(activeScopeFocus.id)?.find((id) => positions.has(id))
    : undefined;
  const effectiveCameraFocus = useMemo(() => activeScopeFocus && !(focus?.wholeTree && !props.generationLimits)
    ? scopeOccurrence ? {
      ids: [scopeOccurrence], token: activeScopeFocus.token, recenterOnResize: false,
    } : null
    : cameraFocus, [scopeOccurrence, activeScopeFocus, cameraFocus, focus?.wholeTree, props.generationLimits]);
  useEffect(() => {
    if (problem || (ready && !nodes.length)) {
      const timer = window.setTimeout(() => setGrowing(false), 0);
      return () => window.clearTimeout(timer);
    }
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (
      !growing ||
      !ready ||
      !nodes.length ||
      (!growthStarted && !reduced)
    )
      return;
    const timer = window.setTimeout(
      () => setGrowing(false),
      reduced ? 0 : treeGrowthDuration(maxGrowthDelay, growthDelays),
    );
    return () => window.clearTimeout(timer);
  }, [
    growing,
    ready,
    nodes.length,
    maxGrowthDelay,
    growthDelays,
    growthStarted,
    problem,
  ]);
  const introOccurrence = user?.personId
    ? personOccurrences.get(user.personId)?.[0]
    : undefined;
  const introPosition = introOccurrence
    ? positions.get(introOccurrence)
    : undefined;
  const introX = introPosition?.x;
  const introY = introPosition?.y;
  const introPortraitsReady = useRef(true);
  useEffect(() => {
    if (!growing || !ready || introX === undefined || introY === undefined ||
        !canvasWidth || !canvasHeight) {
      introPortraitsReady.current = true;
      return;
    }
    const nearby = displayNodes.flatMap((node) => {
      if (node.type !== "person") return [];
      const distance = Math.abs(node.position.x - introX) +
        Math.abs(node.position.y - introY);
      if (Math.abs(node.position.x - introX) > canvasWidth / PERSON_FOCUS_ZOOM ||
          Math.abs(node.position.y - introY) > canvasHeight / PERSON_FOCUS_ZOOM)
        return [];
      const url = mediaPreview(safeUrl(node.data.person.photo));
      return url ? [{ url, distance }] : [];
    }).sort((a, b) => a.distance - b.distance).slice(0, 48);
    if (!nearby.length) {
      introPortraitsReady.current = true;
      return;
    }
    introPortraitsReady.current = false;
    let active = true;
    void Promise.all(nearby.map(({ url }) => {
      const image = new Image();
      image.src = url;
      return image.decode().catch(() => {});
    })).then(() => {
      if (active) introPortraitsReady.current = true;
    });
    return () => { active = false; };
  }, [growing, ready, introX, introY, canvasWidth, canvasHeight, displayNodes]);
  const { rememberContext, resetContext, rememberViewport } =
    useTreeCameraState({
      flow,
      fitTree,
      geometry,
      nodeCount: nodes.length,
      mode: layoutMode,
      reverse,
      ready: ready && !activeFanAnchor,
      // A whole-tree reveal changes the visible graph and launches a layout
      // worker. Wait for its final coordinates before animating the camera.
      // Otherwise the old generation-window geometry consumes the one-shot
      // focus token and the person appears without the requested flight.
      focusReady: !growing && introCameraFinished &&
        (!focus?.wholeTree || (!calculatingLayout && !optimizingLayout &&
          !layoutSettling && focus.ids.every(id => renderVisible.has(id) && positions.has(id)))),
      focus: effectiveCameraFocus,
      returnPersonId: returnTarget?.id || null,
      returnToken: returnTarget?.token || 0,
      restoreViewport,
      onRestoreComplete: clearRestoreViewport,
      personOccurrences,
      onReturnComplete: clearReturnTarget,
      positions,
      selected,
      narrow,
      peopleMap,
      context,
      root,
      initialPersonId:
        mode !== "timeline" &&
        !props.skipInitialGrowth &&
        familyView.mode === "all" &&
        !props.assistantFilter &&
        !focus &&
        !selected.length
          ? user?.personId || null : null,
      onInitialViewReady: markInitialCameraReady,
      manualCameraOverride,
      expanded: fragment.active ? fragment.expanded : familyView.expanded,
      collapsed,
      layoutKey,
      branchAnchor,
    });
  const captureLayoutAnchor = useCallback(
    (id: string, occurrenceId?: string) => {
      // An explicit branch action after growth owns the camera from this point.
      introHandled.current = true;
      setManualCameraOverride(true);
      setIntroCameraFinished(true);
      void flow.setViewport(flow.getViewport(), { duration: 0 });
      const occurrence =
        occurrenceId && positions.has(occurrenceId)
          ? occurrenceId
          : personOccurrences.get(id)?.find((candidate) => positions.has(candidate));
      const position = occurrence ? positions.get(occurrence) : undefined;
      if (position) {
        captureBranch({
          personId: id,
          occurrenceId: occurrence || null,
          position,
          viewport: flow.getViewport(),
          layoutKey,
          context,
        });
      }
      setGrowing(false);
    }, [flow, layoutKey, context, personOccurrences, positions, captureBranch],
  );
  const toggleBranch = useCallback(
    (id: string, occurrenceId?: string) => {
      captureLayoutAnchor(id, occurrenceId);
      if (fragment.active) expandFragment(id);
      else toggleView(id);
    },
    [captureLayoutAnchor, toggleView, fragment.active, expandFragment],
  );
  const cachedCrossingPaths = useMemo(() => {
    // Account, archive and read policy own this canvas's retained route paths.
    void gpuScope;
    return createCrossingPathCache();
  }, [gpuScope]);
  const kinshipDay = new Date().toISOString().slice(0, 10);
  const kinshipReference = props.kinshipReferenceId || (user?.id ? user.personId : undefined);
  const partialGraph = props.remoteFragment?.graphComplete === false;
  const remoteRelations = props.remoteFragment?.state;
  const labelKey = useMemo(() => kinshipReference && !partialGraph ? kinshipLabelKey(
    renderFamily.people, renderFamily.links || [], renderFamily.unions || [], kinshipDay, gpuScope,
  ) : "", [renderFamily.people, renderFamily.links, renderFamily.unions, kinshipDay, gpuScope, kinshipReference, partialGraph]);
  const relationLabel = useMemo(() => {
    if (!kinshipReference) return () => "";
    if (partialGraph) {
      // Paths outside the window must participate in kinship. Only the server's
      // revision-bound labels can describe this incomplete browser graph.
      if (remoteRelations?.stale || remoteRelations?.referenceId !== kinshipReference) return () => "";
      return (person: Family["people"][number]) => {
        if (person.id === kinshipReference) return props.kinshipReferenceId ? "Опорный человек" : "Это вы";
        const label = remoteRelations.relationLabels?.[person.id];
        return typeof label === "string" ? label : "";
      };
    }
    return createPersonRelationLabels(labelKey, kinshipReference,
      props.kinshipReferenceId ? "Опорный человек" : "Это вы");
    // Archive, share grant and read policy isolate the retained snapshot/cache.
  }, [labelKey, kinshipReference, props.kinshipReferenceId, partialGraph, remoteRelations]);
  const actions = useMemo(
    () => ({
      relationLabel,
      publishPerson: props.onPublishPerson,
      publicationUpdate: props.publicationUpdate,
      choose: (id: string, additive = false) => {
        setEdgeChoices([]);
        setScopeFocus(null);
        setManualCameraOverride(true);
        introHandled.current = true;
        void flow.setViewport(flow.getViewport(), { duration: 0 });
        if (!introCameraFinished) setIntroCameraFinished(true);
        onChoose(id, additive);
      },
      selectOnly: (id: string) => {
        setEdgeChoices([]);
        setScopeFocus(null);
        setManualCameraOverride(true);
        introHandled.current = true;
        void flow.setViewport(flow.getViewport(), { duration: 0 });
        if (!introCameraFinished) setIntroCameraFinished(true);
        onSelectOnly(id);
      },
      collapse: toggleBranch,
      expand: toggleBranch,
      reference: (personId: string, occurrenceId: string) => {
        const ids = personOccurrences.get(personId) || [];
        const next = ids[(ids.indexOf(occurrenceId) + 1) % ids.length];
        if (next)
          void fitTree({
            ids: [next],
            maxZoom: 1,
            padding: 0.6,
          });
      },
    }),
    [
      onChoose,
      onSelectOnly,
      toggleBranch,
      personOccurrences,
      flow,
      fitTree,
      introCameraFinished,
      relationLabel,
      props.onPublishPerson,
      props.publicationUpdate,
    ],
  );
  const connections = useMemo(() => archiveConnections(renderFamily), [renderFamily]);
  const readPreparedEdges = useMemo(
    () => {
      const prepared = new Map<boolean, ReturnType<typeof prepareTreeEdges>>();
      return (print = false) => {
        const retained = prepared.get(print);
        if (retained) return retained;
        const next = prepareTreeEdges({
          mode: layoutMode,
          geometry,
          connections,
          visible: renderVisible,
          positions,
          occurrencePeople,
          peopleMap,
          highlighted,
          selectedEdge: props.selectedEdge,
          extraVisible,
          preview: props.preview,
          onEdge,
          onChoices: setEdgeChoices,
          growthDelays,
          crossingPaths: !print && manual.dragging ? () => new Map() : cachedCrossingPaths,
          crossingZoom: print ? 1 : crossingZoom,
        });
        prepared.set(print, next);
        return next;
      };
    },
    [
      layoutMode,
      geometry,
      connections,
      renderVisible,
      positions,
      occurrencePeople,
      peopleMap,
      highlighted,
      props.selectedEdge,
      extraVisible,
      props.preview,
      onEdge,
      growthDelays,
      cachedCrossingPaths,
      crossingZoom,
      manual.dragging,
    ],
  );
  const readDisplayEdges = useMemo(
    () => {
      const edges = new Map<boolean, RelationshipEdgeType[]>();
      return (print = false) => {
        const retained = edges.get(print);
        if (retained) return retained;
        const next = applyTreeEdgePermissions(readPreparedEdges(print), {
          family: renderFamily,
          user,
          peopleMap,
          canEdit: props.canEdit,
          busy: props.busy,
        });
        edges.set(print, next);
        return next;
      };
    },
    [readPreparedEdges, renderFamily, user, peopleMap, props.canEdit, props.busy],
  );
  // Chronology does not draw graph edges. Keep their preparation lazy so
  // searching its rows cannot reroute the hidden tree; exports can still read
  // the current geometry and permissions from their committed snapshot.
  const displayEdges = useMemo(
    () => mode === "timeline" ? [] : readDisplayEdges(),
    [mode, readDisplayEdges],
  );
  const settledGeometry = useRef<typeof geometry>(null);
  const committedScene = useRef<{
    geometry: typeof geometry;
    scope: string;
    gpu: boolean;
  } | null>(null);
  useLayoutEffect(() => {
    if (!ready || !geometry) return;
    const previous = settledLayout.current;
    const previousScope = settledScope.current;
    const oldNodes = settledNodes.current;
    const oldEdges = settledEdges.current;
    // A GPU overview had no native cards/branches to animate out. Creating
    // those wrappers only for the transition makes a large archive stall.
    const oldWasGpu = committedScene.current?.gpu === true &&
      committedScene.current.geometry === settledGeometry.current &&
      committedScene.current.scope === gpuScope;
    settledLayout.current = layoutKey;
    settledScope.current = gpuScope;
    settledGeometry.current = geometry;
    settledNodes.current = displayNodes;
    settledEdges.current = displayEdges;
    if (previousScope !== gpuScope) {
      setLayoutTransition(null);
      setLayoutSettling(false);
      if (layoutTimer.current !== null) window.clearTimeout(layoutTimer.current);
      layoutTimer.current = null;
      return;
    }
    if (!previous || previous === layoutKey) return;
    const nodeIds = new Set(displayNodes.map((node) => node.id));
    const edgeIds = new Set(displayEdges.map((edge) => edge.id));
    const previousIds = new Set(oldNodes.map((node) => node.id));
    setLayoutTransition({
      scope: gpuScope,
      origins: treeMotionOrigins(nodes, new Map(oldNodes.map(node => [node.id, node.position]))),
      enteringNodes: new Set(
        displayNodes
          .filter((node) => oldWasGpu || !previousIds.has(node.id))
          .map((node) => node.id),
      ),
      exitingNodes: oldWasGpu ? [] : oldNodes.filter((node) => !nodeIds.has(node.id)),
      exitingEdges: oldWasGpu ? [] : oldEdges.filter((edge) => !edgeIds.has(edge.id)),
    });
    setLayoutSettling(true);
    if (layoutTimer.current !== null) window.clearTimeout(layoutTimer.current);
    layoutTimer.current = window.setTimeout(() => {
      setLayoutTransition(null);
      setLayoutSettling(false);
      layoutTimer.current = null;
    }, TREE_LAYOUT_TRANSITION_MS);
  }, [geometry, layoutKey, ready, displayNodes, displayEdges, gpuScope, nodes]);
  useEffect(
    () => () => {
      if (layoutTimer.current !== null)
        window.clearTimeout(layoutTimer.current);
    },
    [],
  );
  const renderedNodes = useMemo(
    () =>
      layoutTransition?.scope === gpuScope
        ? [
            ...displayNodes.map((node) =>
              layoutTransition.enteringNodes.has(node.id)
                ? {
                    ...node,
                    className: `${node.className || ""} tree-enter-node`,
                    style: { ...node.style,
                      "--tree-enter-x": `${(layoutTransition.origins.get(node.id)?.x ?? node.position.x) - node.position.x}px`,
                      "--tree-enter-y": `${(layoutTransition.origins.get(node.id)?.y ?? node.position.y) - node.position.y}px`,
                    } as CSSProperties,
                  }
                : node,
            ),
            ...layoutTransition.exitingNodes.map((node) => ({
              ...node,
              className: `${node.className || ""} tree-exit-node`,
              style: { ...node.style, pointerEvents: "none" as const },
              selectable: false,
              focusable: false,
            })),
          ]
        : displayNodes,
    [displayNodes, layoutTransition, gpuScope],
  );
  const renderedEdges = useMemo(
    () =>
      layoutTransition?.scope === gpuScope
        ? [
            ...displayEdges,
            ...layoutTransition.exitingEdges.map((edge) => ({
              ...edge,
              className: `${edge.className || ""} tree-exit-edge`,
              selectable: false,
              focusable: false,
            })),
          ]
        : displayEdges,
    [displayEdges, layoutTransition, gpuScope],
  );
  const overviewAvailable = mode !== "timeline" &&
    nodes.length >= 600 && !growing && !layoutSettling && !manual.active;
  const distantScene = overviewAvailable && distantZoom;
  // Use the existing distant canvas scene for large introductions instead of
  // mounting hundreds of SVG edge wrappers during the short growth sequence.
  const progressiveCanvasIntro = progressiveIntroRequested && nodes.length >= 500;
  const [gpuReadyScene, setGpuReadyScene] = useState<{ geometry: typeof geometry; scope: string } | null>(null);
  const [gpuReadyScope, setGpuReadyScope] = useState<string | null>(null);
  const [gpuFailedScope, setGpuFailedScope] = useState<string | null>(null);
  const [gpuFallbackReason, setGpuFallbackReason] = useState("");
  const [gpuHovered, setGpuHovered] = useState("");
  const [gpuFocused, setGpuFocused] = useState("");
  const [connecting, setConnecting] = useState(false);
  const gpuOverlayEdges = useMemo(() => renderedEdges.filter((edge) => edge.selected ||
    !["parent", "spouse"].includes(edge.data?.connection.type || "")), [renderedEdges]);
  const gpuSceneMatches = gpuReadyScene?.geometry === geometry && gpuReadyScene?.scope === gpuScope;
  // While a worker prepares the next projection, keep the ready current scene.
  // A pending layout must not create a new GPU scene or mount the old archive
  // as native cards just because its busy indicator appeared.
  // Once the archive has a working GPU context, filtered views keep it too.
  // Crossing the size threshold during navigation must not mount hundreds of
  // native cards just for a transition and rebuild the GPU again on return.
  // A rapid next switch can arrive before onReady acknowledges the previous
  // geometry. The context is still usable within the same access scope.
  const gpuEligible = (nodes.length >= GPU_SCENE_MIN_NODES || gpuReadyScope === gpuScope) && initialCameraReady && (gpuReadyScope === gpuScope || (ready && !layoutBusy)) &&
    (flatTree || (!!activeFanAnchor && gpuReadyScope === gpuScope)) && !connecting && gpuFailedScope !== gpuScope &&
    gpuOverlayEdges.length <= 64 && nodes.every((node) => GpuPortraitCache.supported(node.data.person.photo));
  // A remounted canvas needs its own first frame and portrait handoff, even
  // when cancelling a connection leaves the layout geometry unchanged.
  if (!gpuEligible && gpuReadyScene) setGpuReadyScene(null);
  if (!gpuEligible && gpuReadyScope) setGpuReadyScope(null);
  const gpuActive = !growing && gpuEligible && (gpuSceneMatches || gpuReadyScope === gpuScope);
  useLayoutEffect(() => {
    committedScene.current = { geometry, scope: gpuScope, gpu: gpuActive };
  }, [geometry, gpuScope, gpuActive]);
  const gpuReady = useCallback(() => {
    setGpuReadyScope(gpuScope);
    setGpuReadyScene({ geometry, scope: gpuScope });
  }, [geometry, gpuScope]);
  const gpuFailure = useCallback((reason: string) => {
    setGpuFailedScope(gpuScope); setGpuReadyScene(null); setGpuFallbackReason(reason);
  }, [gpuScope]);
  const keepRequestedFocus =
    props.skipInitialGrowth || !!focus || selected.length > 0;
  useEffect(() => {
    if (
      growing ||
      (gpuEligible && !gpuActive) ||
      !initialCameraReady ||
      !ready ||
      !nodes.length ||
      !canvasWidth ||
      !canvasHeight ||
      introHandled.current
    )
      return;
    let active = true;
    const done = () => {
      if (active) {
        // Starting a transition does not mean it has reached its destination.
        // A resize or a layout update can restart this effect mid-flight.
        introHandled.current = true;
        setIntroCameraFinished(true);
        introComplete.current?.();
      }
    };
    if (
      introX === undefined ||
      introY === undefined ||
      keepRequestedFocus ||
      manualCameraOverride ||
      familyView.mode !== "all"
    ) {
      done();
      return () => {
        active = false;
      };
    }
    const camera = flow.getViewport();
    if (
      Math.abs(camera.zoom - PERSON_FOCUS_ZOOM) < 0.001 &&
      Math.abs(
        camera.x + (introX + nodeWidth / 2) * camera.zoom - canvasWidth / 2,
      ) < 2 &&
      Math.abs(
        camera.y + (introY + nodeHeight / 2) * camera.zoom - canvasHeight / 2,
      ) < 2
    ) {
      done();
      return () => {
        active = false;
      };
    }
    // Use worker geometry: fitView depends on React Flow's measured nodes,
    // which can still be updating as growth and virtualization finish.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        void flow
          .setCenter(introX + nodeWidth / 2, introY + nodeHeight / 2, {
            zoom: PERSON_FOCUS_ZOOM,
            duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 620,
            ease: (progress) => 1 - (1 - progress) ** 3,
          })
          .then(done, done);
      });
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [
    growing,
    gpuEligible,
    gpuActive,
    initialCameraReady,
    ready,
    nodes.length,
    introX,
    introY,
    nodeWidth,
    nodeHeight,
    keepRequestedFocus,
    manualCameraOverride,
    canvasWidth,
    canvasHeight,
    familyView.mode,
    flow,
    narrow,
  ]);
  const gpuEdges = useMemo(() => {
    const overlays = new Set(gpuOverlayEdges.map((edge) => edge.id));
    return renderedEdges.filter((edge) => !overlays.has(edge.id));
  }, [renderedEdges, gpuOverlayEdges]);
  const gpuActions = useMemo(() => ({
    ...actions,
    currentPeople,
    gpu: gpuActive,
    // React Flow first mounts at zoom 1, before fitView. Fetching portraits
    // there would request every thumb and delay hydration/the GPU handoff.
    deferPortraits: !initialCameraReady || (renderedNodes.length >= GPU_SCENE_MIN_NODES &&
      (layoutSettling || layoutBusy || (gpuEligible && !gpuActive && !growing))),
  }), [actions, currentPeople, gpuActive, initialCameraReady, renderedNodes.length, layoutSettling, layoutBusy, gpuEligible, growing]);
  const gpuPinnedOverlayIds = useMemo(() => {
    const ids = new Set([gpuFocused]);
    for (const node of nodes.filter((node) => node.selected).slice(0, 24)) ids.add(node.id);
    for (const edge of gpuOverlayEdges) { ids.add(edge.source); ids.add(edge.target); }
    return ids;
  }, [nodes, gpuFocused, gpuOverlayEdges]);
  const gpuOverlayIds = useMemo(() => {
    // Hovering a node already shown for selection/focus must not replace the
    // React Flow nodes: their measured handle bounds are needed immediately on mousedown.
    if (!gpuHovered || gpuPinnedOverlayIds.has(gpuHovered)) return gpuPinnedOverlayIds;
    return new Set([...gpuPinnedOverlayIds, gpuHovered]);
  }, [gpuPinnedOverlayIds, gpuHovered]);
  const distantOverlayIds = useMemo(() => {
    const ids = new Set<string>();
    for (const edge of gpuOverlayEdges) { ids.add(edge.source); ids.add(edge.target); }
    return ids;
  }, [gpuOverlayEdges]);
  const distantOverlayEdgeIds = useMemo(() =>
    new Set(gpuOverlayEdges.map((edge) => edge.id)), [gpuOverlayEdges]);
  const canvasEdges = useMemo(() => distantScene
    ? displayEdges.filter((edge) => !distantOverlayEdgeIds.has(edge.id))
    : displayEdges, [displayEdges, distantScene, distantOverlayEdgeIds]);
  const gpuHitIndex = useMemo(() => {
    const index = new Spatial<{ left: number; right: number; top: number; bottom: number; node: PersonNodeType }>();
    for (const node of nodes) index.add({ node, left: node.position.x, top: node.position.y,
      right: node.position.x + (node.width || 220), bottom: node.position.y + (node.height || 264) });
    return index;
  }, [nodes]);
  const gpuMoving = () => !!container.current?.querySelector('.tree-gpu-scene[data-gpu-moving="true"]');
  const gpuPersonAt = (clientX: number, clientY: number) => {
    if (activeFanAnchor || gpuMoving()) return;
    const bounds = container.current?.getBoundingClientRect();
    if (!bounds) return;
    const camera = flow.getViewport(), x = (clientX - bounds.left - camera.x) / camera.zoom,
      y = (clientY - bounds.top - camera.y) / camera.zoom;
    return gpuHitIndex.query({ left: x, right: x, top: y, bottom: y })
      .sort((a, b) => Math.hypot((a.left + a.right) / 2 - x, (a.top + a.bottom) / 2 - y) -
        Math.hypot((b.left + b.right) / 2 - x, (b.top + b.bottom) / 2 - y))[0]?.node;
  };
  const gpuPressPerson = useRef("");
  const gpuLongPress = useLongPress<HTMLDivElement>(() => {
    if (gpuPressPerson.current) actions.selectOnly(gpuPressPerson.current);
  });
  useEffect(() => {
    if (!gpuActive || activeFanAnchor || !gpuFocused) return;
    const frame = requestAnimationFrame(() => container.current?.querySelector<HTMLButtonElement>(
      `.react-flow__node[data-id="${CSS.escape(gpuFocused)}"] .flow-person-content`,
    )?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [gpuFocused, gpuActive, activeFanAnchor]);
  const [anchorNotice, setAnchorNotice] = useState("");
  const [savingGenerationPreferences, setSavingGenerationPreferences] = useState(false);
  useEffect(() => {
    if (!anchorNotice) return;
    const timer = window.setTimeout(() => setAnchorNotice(""), 6000);
    return () => window.clearTimeout(timer);
  }, [anchorNotice]);
  // Claim synchronously: React's busy state alone cannot serialize two events
  // before it commits. Anchor changes and reset write the same preferences.
  const savingGenerations = useRef(false);
  const { onGenerationAnchor, onResetGenerations } = props;
  const saveGenerationAnchor = useCallback(async (id: string) => {
    if (savingGenerations.current || !onGenerationAnchor) return false;
    savingGenerations.current = true;
    setSavingGenerationPreferences(true);
    const person = currentPeople.get(id);
    try {
      await onGenerationAnchor(id);
      setAnchorNotice(`Опорный человек: ${person ? fullName(person) : id}`);
      return true;
    } catch (error: unknown) {
      setAnchorNotice(error instanceof Error ? error.message : "Не удалось сохранить опорного человека");
      return false;
    } finally {
      savingGenerations.current = false;
      setSavingGenerationPreferences(false);
    }
  }, [onGenerationAnchor, currentPeople]);
  const resetGenerations = useCallback(async () => {
    if (savingGenerations.current || !onResetGenerations) return;
    savingGenerations.current = true;
    setSavingGenerationPreferences(true);
    try {
      await onResetGenerations();
      setAnchorNotice("Ограничения поколений сняты");
    } catch (error: unknown) {
      setAnchorNotice(error instanceof Error ? error.message : "Не удалось снять ограничения поколений");
    } finally {
      savingGenerations.current = false;
      setSavingGenerationPreferences(false);
    }
  }, [onResetGenerations]);
  const reanchorHiddenPerson = useCallback(async (id: string) => {
    // Only exclusion by the generation window changes its anchor. Assistant
    // filters, collapsed branches and ordinary card selection keep their policy.
    if (!props.generationLimits || !generationRange || generationRange.has(id) ||
        !currentPeople.has(id)) return false;
    return saveGenerationAnchor(id);
  }, [props.generationLimits, generationRange, currentPeople, saveGenerationAnchor]);
  const reanchoredFocus = useRef<number | null>(null);
  const chooseFragmentPerson = async (id: string) => {
    if (props.generationLimits && !(await saveGenerationAnchor(id))) return;
    setIntroCameraFinished(true);
    setManualCameraOverride(true);
    clearBranchAnchor();
    clearRestoreViewport();
    fragment.choose(id);
    returnToPerson(id);
  };
  useEffect(() => {
    if (!focus?.reanchor || focus.ids.length !== 1 ||
        reanchoredFocus.current === focus.token || savingGenerationPreferences) return;
    reanchoredFocus.current = focus.token;
    void reanchorHiddenPerson(focus.ids[0]);
  }, [focus, savingGenerationPreferences, reanchorHiddenPerson]);
  const focusSelected = async () => {
    if (selected.length === 1 && props.assistantFilter &&
        !assistantVisiblePeople(renderFamily.people, new Set(selected), props.assistantFilter).has(selected[0])) {
      setAnchorNotice("Человек скрыт фильтром исследования. Снимите фильтр, чтобы перейти к нему");
      return;
    }
    if (selected.length === 1 && await reanchorHiddenPerson(selected[0])) return;
    void fitTree({
      ids: selected,
      minZoom: selected.length === 1 ? PERSON_FOCUS_ZOOM : 0.05,
      maxZoom: selected.length === 1 ? PERSON_FOCUS_ZOOM : 1,
      padding: 0.4,
      duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 480,
      ease: (progress) => 1 - (1 - progress) ** 3,
    });
  };
  const middleAnchor = useMiddlePersonAnchor(
    !!props.onGenerationAnchor && !cameraLocked && !layoutBusy && !activeFanAnchor,
    (target, x, y) => {
      if (!(target instanceof Element)) return null;
      if (target.closest(".tree-spatial-canvas")) return depthCameraRef.current?.personAt(x, y) || null;
      const content = target.closest(".flow-person-content, .timeline-person");
      if (content)
        return content.closest("[data-person-id]")?.getAttribute("data-person-id") ?? null;
      if (!(distantScene || gpuActive) || !target.closest(".react-flow__pane")) return null;
      const bounds = container.current?.getBoundingClientRect();
      return bounds
        ? hitDistantScene(nodes, displayEdges, flow.getViewport(), {
            x: x - bounds.left,
            y: y - bounds.top,
          })?.node?.data.person.id ?? null
        : null;
    },
    (id) => {
      void saveGenerationAnchor(id);
    },
  );
  const flowNodes = useMemo(() => gpuActive
    ? renderedNodes.map((node) => node.type === "household" ? ({ ...node, hidden: true }) : ({ ...node,
      hidden: !gpuOverlayIds.has(node.id), className: `${node.className || ""} tree-gpu-node-overlay` }))
    : distantScene
    ? renderedNodes.map((node) => node.type === "household" ? ({ ...node, hidden: true }) : ({
      ...node, hidden: !distantOverlayIds.has(node.id),
      className: `${node.className || ""} tree-gpu-node-overlay`,
    }))
    : progressiveCanvasIntro
    ? renderedNodes.map((node) => ({ ...node, hidden: true }))
    : renderedNodes, [renderedNodes, distantScene, progressiveCanvasIntro,
      gpuActive, gpuOverlayIds, distantOverlayIds]);
  const flowEdges = useMemo(() => gpuActive ? gpuOverlayEdges : distantScene ? gpuOverlayEdges : progressiveCanvasIntro
    // Hidden EdgeWrappers still subscribe to every camera update and resolve
    // their handles. Canvas owns these routes; React Flow only needs the nodes
    // (with dimensions intact) for fitView and person camera targets.
    ? []
    : renderedEdges, [renderedEdges, distantScene, progressiveCanvasIntro, gpuActive, gpuOverlayEdges]);
  const overviewHouseholds = useMemo(() => displayNodes.filter(
    (node): node is HouseholdNodeType => node.type === "household",
  ), [displayNodes]);
  const viewContext = useRef<ResearchTreeViewContext>({ mode: "generations", personIds: [], filtered: false, fragment: false });
  useLayoutEffect(() => {
    viewContext.current = {
      mode: activeFanAnchor ? "fan" : depthEnabled ? "depth" : mode,
      personIds: activeFanAnchor
        ? [...new Set(ancestorFanSlots(fanFamily.people, activeFanAnchor).flatMap(slot => slot.personId ? [slot.personId] : []))]
        : [...visible],
      filtered: !!props.assistantFilter || !!generationRange || familyView.mode !== "all" || collapsed.size > 0,
      fragment: fragment.active,
    };
  }, [activeFanAnchor, depthEnabled, mode, fanFamily.people, visible, props.assistantFilter,
    generationRange, familyView.mode, collapsed.size, fragment.active]);
  const exportSnapshot = useRef({
    ready,
    layoutBusy,
    family,
    reverse,
    extraVisible,
    depthScope: depthEnabled ? depth.front : null,
    tree: {
      nodes: displayNodes,
      get edges() { return readDisplayEdges(true); },
      actions,
      title: family.title,
      white: props.colorScheme === "white",
    },
  });
  useLayoutEffect(() => {
    exportSnapshot.current = {
      ready,
      layoutBusy,
      family,
      reverse,
      extraVisible,
      depthScope: depthEnabled ? depth.front : null,
      tree: {
        nodes: displayNodes,
        get edges() { return readDisplayEdges(true); },
        actions,
        title: family.title,
        white: props.colorScheme === "white",
      },
    };
  }, [ready, layoutBusy, displayNodes, readDisplayEdges, actions, family, reverse, extraVisible, props.colorScheme, depthEnabled, depth.front]);
  const ensureExportOverview = props.remoteFragment?.ensureOverview;
  useImperativeHandle(
    exportRef,
    () => {
      const preparedTree = async (signal?: AbortSignal) => {
        for (let attempt = 0; attempt < 300; attempt++) {
          signal?.throwIfAborted();
          const current = exportSnapshot.current;
          if (current.ready && !current.layoutBusy) {
            if (!current.depthScope) return current.tree;
            const { prepareTreeExport } = await import("./tree-export-model");
            return prepareTreeExport(current.family, current.depthScope, current.reverse,
              current.tree.white, current.tree.actions, signal, current.extraVisible);
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error("Не удалось дождаться построения древа.");
      };
      const selectedTree = async (
        signal?: AbortSignal,
        scope: TreeExportScope = "current",
        anchorId?: string,
        generations = 5,
      ) => {
        if (scope === "current") return preparedTree(signal);
        signal?.throwIfAborted();
        // This resolves after React commits the full graph, so the snapshot
        // below cannot accidentally export only the former server window.
        await ensureExportOverview?.();
        signal?.throwIfAborted();
        const current = exportSnapshot.current;
        const { prepareTreeExport } = await import("./tree-export-model");
        return prepareTreeExport(
          current.family,
          treeExportPeople(current.family, scope, anchorId, generations),
          current.reverse,
          current.tree.white,
          current.tree.actions,
          signal,
          current.extraVisible,
        );
      };
      return {
        getViewContext() { return viewContext.current; },
        async optimizeLayout(goal) {
          if (mode !== "generations" || activeFanAnchor || depthEnabled)
            throw new Error("Откройте обычное 2D-древо для оптимизации расположения.");
          if (cameraLocked || calculatingLayout) throw new Error("Дождитесь отрисовки древа.");
          return optimize(goal, geometry);
        },
        async recalculateLayout() {
          if (mode !== "generations" || activeFanAnchor || depthEnabled)
            throw new Error("Откройте обычное 2D-древо для пересчёта расположения.");
          // Wait for a filter's ordinary layout before reading its projection.
          await preparedTree();
          const message = await currentRecalculation.current();
          resetContext();
          return message;
        },
        setManualLayout(enabled) {
          if (enabled && (!desktopEditing || !flatTree || activeFanAnchor))
            throw new Error("Ручная расстановка доступна на компьютере в обычном 2D-древе.");
          if (enabled && !manualAvailable) throw new Error("Дождитесь отрисовки древа.");
          setManualLayoutEnabled(enabled);
          return enabled ? "Ручная расстановка включена: перемещайте карточки по горизонтали. Супруги двигаются вместе." : "Ручная расстановка выключена. Расположение сохранено для текущего вида и PDF.";
        },
        async visiblePersonIds(signal) {
          signal?.throwIfAborted();
          if (exportSnapshot.current.depthScope) return [...exportSnapshot.current.depthScope];
          const tree = await preparedTree(signal);
          return [...new Set(tree.nodes.flatMap((node) =>
            node.type === "person" ? [node.data.person.id] : [],
          ))];
        },
        async exportPdf(signal, scope, anchorId, generations, onProgress) {
          const tree = await selectedTree(signal, scope, anchorId, generations);
          const { exportTreePdf } = await import("./tree-pdf");
          await exportTreePdf(tree, signal, onProgress);
        },
      };
    },
    [mode, activeFanAnchor, depthEnabled, cameraLocked, calculatingLayout, optimize, resetContext, ensureExportOverview, geometry, desktopEditing, flatTree, manualAvailable, setManualLayoutEnabled],
  );
  useEffect(() => {
    if (!growing || !ready || !initialCameraReady || growthStarted)
      return;
    let frame = 0;
    let mountAttempts = 0;
    const portraitDeadline = performance.now() + 3000;
    const startWhenMounted = () => {
      const element = container.current;
      if (!element) return;
      const mountedNodes = element.querySelectorAll(".react-flow__node").length;
      const mountedEdges = element.querySelectorAll(".react-flow__edge").length;
      const portraits = element.querySelectorAll<HTMLImageElement>(
        ".react-flow__node .person-avatar img",
      );
      const portraitsReady = Array.from(portraits).every((image) => image.complete);
      // React Flow measures nodes before rendering their edges. Give both a
      // shared animation start, or a late edge may follow its descendant card.
      const mounted = progressiveCanvasIntro
        ? !!element.querySelector(".tree-distant-portraits")
        :
        displayNodes.length <= 2000
          ? mountedNodes >= displayNodes.length &&
            mountedEdges >= displayEdges.length
          : mountAttempts >= 2 &&
            mountedNodes > 0 &&
            (!displayEdges.length || mountedEdges > 0);
      if (mounted && ((portraitsReady && introPortraitsReady.current &&
          (!gpuEligible || gpuReadyScope === gpuScope)) ||
          performance.now() >= portraitDeadline)) {
        setGrowthStarted(true);
      } else if (!mounted && ++mountAttempts >= 30) {
        setGrowthStarted(true);
      } else {
        frame = requestAnimationFrame(startWhenMounted);
      }
    };
    frame = requestAnimationFrame(startWhenMounted);
    return () => cancelAnimationFrame(frame);
  }, [
    growing,
    ready,
    initialCameraReady,
    growthStarted,
    displayNodes.length,
    displayEdges.length,
    progressiveCanvasIntro,
    gpuEligible,
    gpuReadyScope,
    gpuScope,
  ]);
  const connect = useCallback(
    (c: FlowConnection) => {
      if (c.source && c.target)
        onConnect({
          from: occurrencePeople.get(c.source) || c.source,
          to: occurrencePeople.get(c.target) || c.target,
          type: "parent",
        });
    },
    [onConnect, occurrencePeople],
  );
  function prepareView(intent: ViewIntent) {
    void prepareViewTransition(props.remoteFragment &&
      (props.remoteFragment.state || props.remoteFragment.graphComplete === false)
      ? props.remoteFragment.ensureOverview : undefined,
      isCurrent => setPreparedView({ intent, isCurrent }),
      error => setAnchorNotice(error instanceof Error ? error.message : "Не удалось загрузить древо"));
  }
  function switchMode(next: TreeMode) {
    prepareView({ kind: "mode", mode: next });
  }
  // Loading an overview can publish state before React commits it. Consume the
  // intent only after that commit, using this render's family/index/handlers.
  // Direct view changes invalidate its token, including while it waits here.
  useLayoutEffect(() => {
    if (!preparedView) return;
    if (!preparedView.isCurrent()) {
      setPreparedView(null);
      return;
    }
    if (props.remoteFragment?.graphComplete === false) return;
    setPreparedView(null);
    const intent = preparedView.intent;
    if (intent.kind !== "mode") {
      const next = intent.anchorId;
      if (!next || !currentPeople.has(next)) return;
      if (intent.kind === "fan") {
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        fanMorphSources.current = !reduced && container.current
          ? captureFanMorphSources(container.current, fanFamily, next, { nodes, viewport: flow.getViewport() }) : [];
        rememberContext();
        clearReturnTarget();
        rememberFanReturn({ anchorId: next, mode, familyMode: familyView.mode, viewport: flow.getViewport() });
        setGrowing(false);
        setEdgeChoices([]);
        setCreateAt(null);
        setFanRevealing(!reduced);
        setFanAnchor(next);
      } else {
        setFanRevealing(false);
        props.onClearAssistantFilter?.();
        captureLayoutAnchor(next);
        rememberContext();
        clearReturnTarget();
        clearFanReturn();
        setFanAnchor(null);
        if (intent.kind === "family") familyView.enter(next);
        else familyView.enterCommon(next);
      }
      return;
    }
    const next = intent.mode;
    clearBranchAnchor();
    props.onModeChange?.(next);
    setScopeFocus(null);
    setManualCameraOverride(true);
    void flow.setViewport(flow.getViewport(), { duration: 0 });
    if (!introCameraFinished) setIntroCameraFinished(true);
    setFanRevealing(false);
    rememberContext();
    setGrowing(false);
    if (activeFanAnchor) {
      const target = selected[0] || activeFanAnchor;
      leaveFan(target, next, familyView.mode);
    }
    setMode(next);
    setEdgeChoices([]);
  }, [preparedView, props, flow, introCameraFinished, rememberContext, activeFanAnchor,
    setMode, currentPeople, family, clearReturnTarget, mode, familyView, setFanAnchor,
    selected, returnToPerson, nodes, fanFamily, captureLayoutAnchor, clearBranchAnchor, rememberFanReturn, clearFanReturn, leaveFan]);
  const preferencesAction = props.onPreferences && (
    <button
      type="button"
      className="tree-preferences-trigger"
      aria-label="Настройки древа"
      title="Настройки древа"
      aria-haspopup="dialog"
      onClick={props.onPreferences}
    >
      <Settings size={19} aria-hidden="true" />
    </button>
  );
  return (
    <TreeActions.Provider value={gpuActions}>
      <TreePublicationProvider scope={gpuScope} enabled={!!props.onPublishPerson}
        update={props.publicationUpdate?.archiveId === (gpuArchiveContext?.id || null)
          ? props.publicationUpdate : null}>
      <div
        ref={container}
        inert={props.covered || undefined}
        data-layout-ready={ready}
        data-camera-ready={initialCameraReady}
        data-layout-update={updateKind || "cached"}
        data-layout-people={renderVisible.size}
        data-fragment-anchor={fragment.active ? fragment.anchorId : undefined}
        data-depth-anchor={depthEnabled ? depth.anchorId : undefined}
        className={`tree-canvas mode-${mode} ${manual.active ? "is-manual-layout" : ""} ${props.colorScheme === "white" ? "theme-white" : ""} has-portrait-cards ${activeFanAnchor ? "is-fan" : ""} ${fanRevealing ? "is-fan-revealing" : ""} ${growthPreparing ? "is-growth-preparing" : ""} ${growthActive ? "is-growing" : ""} ${layoutSettling ? "is-layout-settling" : ""} ${screen.fullscreen ? "is-fullscreen" : ""}`}
        style={growthCanvasStyle}
        data-renderer={gpuActive ? "webgl2" : "react-flow"}
        data-gpu-scene-match={gpuReadyScene?.geometry === geometry && gpuReadyScene?.scope === gpuScope ? "true" : "false"}
        data-gpu-fallback={gpuFailedScope === gpuScope ? gpuFallbackReason || undefined : undefined}
        data-distant-overlay={distantScene && gpuOverlayEdges.length > 0 || undefined}
        role={gpuActive && !activeFanAnchor ? "application" : undefined}
        onPointerMoveCapture={(event) => {
          if (manual.onPointerMove(event)) return;
          gpuLongPress.handlers.onPointerMove(event);
          if (!gpuActive || activeFanAnchor || event.pointerType === "touch") return;
          const target = event.target as Element;
          const native = target.closest(".react-flow__node-person")?.getAttribute("data-id");
          const id = native || (target.closest(".react-flow__pane") && !event.buttons
            ? gpuPersonAt(event.clientX, event.clientY)?.id : "") || "";
          setGpuHovered((current) => current === id ? current : id);
        }}
        onPointerLeave={() => setGpuHovered("")}
        onPointerUpCapture={(event) => { if (!manual.onPointerUp(event)) gpuLongPress.handlers.onPointerUp(event); }}
        onPointerCancelCapture={(event) => { if (!manual.onPointerCancel(event)) gpuLongPress.handlers.onPointerCancel(); }}
        onLostPointerCapture={(event) => { if (!manual.onPointerCancel(event)) gpuLongPress.handlers.onLostPointerCapture(); }}
        onKeyDownCapture={manual.onKeyDown}
        onFocusCapture={(event) => {
          const target = event.target as Element;
          const id = target.closest(".react-flow__node-person")?.getAttribute("data-id");
          if (gpuActive && id) setGpuFocused(id);
        }}
        onKeyDown={(event) => {
          if (!gpuActive || activeFanAnchor || gpuMoving() || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Enter", " "].includes(event.key)) return;
          const target = event.target as HTMLElement;
          if (target !== container.current && !target.classList.contains("flow-person-content")) return;
          const camera = flow.getViewport();
          const cx = (canvasWidth / 2 - camera.x) / camera.zoom, cy = (canvasHeight / 2 - camera.y) / camera.zoom;
          const current = nodes.find((node) => node.id === gpuFocused) || [...nodes].sort((a, b) =>
            Math.hypot(a.position.x - cx, a.position.y - cy) - Math.hypot(b.position.x - cx, b.position.y - cy))[0];
          if (!current) return;
          event.preventDefault(); event.stopPropagation();
          if (event.key === "Enter" || event.key === " ") { actions.choose(current.data.person.id, event.shiftKey); return; }
          const dx = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
          const dy = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
          const score = (node: PersonNodeType) => {
            const x = node.position.x - current.position.x, y = node.position.y - current.position.y;
            return x * dx + y * dy > 1 ? Math.hypot(x, y) + Math.abs(x * dy - y * dx) * 2 : Infinity;
          };
          const next = nodes.filter((node) => node.id !== current.id && Number.isFinite(score(node)))
            .sort((a, b) => score(a) - score(b))[0] || current;
          setGpuFocused(next.id);
          setManualCameraOverride(true);
          void flow.setCenter(next.position.x + (next.width || 220) / 2,
            next.position.y + (next.height || 264) / 2,
            { zoom: Math.min(1, Math.max(PERSON_FOCUS_ZOOM, camera.zoom)), duration: 0 });
        }}
        onPointerDownCapture={(event) => {
          if (manual.onPointerDown(event)) return;
          if (gpuActive) {
            gpuPressPerson.current = (event.target as Element).closest(".react-flow__pane")
              ? gpuPersonAt(event.clientX, event.clientY)?.data.person.id || "" : "";
            if (gpuPressPerson.current) gpuLongPress.handlers.onPointerDown(event);
            else gpuLongPress.cancel();
          } else gpuLongPress.cancel();
          edgePan.onPointerDownCapture(event);
          middleAnchor.onPointerDownCapture(event);
        }}
        onMouseDownCapture={(event) => { if (!manual.onMouseDown(event)) middleAnchor.onMouseDownCapture(event); }}
        onAuxClickCapture={middleAnchor.onAuxClickCapture}
        onClickCapture={(event) => {
          if (manual.onClick(event)) return;
          edgePan.onClickCapture(event);
          if (gpuLongPress.suppressClick.current) {
            gpuLongPress.suppressClick.current = false;
            // Only the long press's canvas click is suppressed. Toolbar actions
            // also remain reachable through keyboard activation after a hold.
            if ((event.target as Element).closest(".react-flow__pane")) {
              event.preventDefault(); event.stopPropagation();
            }
          }
        }}
        tabIndex={gpuActive && !activeFanAnchor ? 0 : -1}
        aria-busy={layoutBusy || !initialCameraReady || growthPreparing || growthActive}
        onContextMenu={(event) => {
          if (growthActive || layoutBusy) {
            event.preventDefault();
            return;
          }
          const target = event.target as Element;
          if (gpuActive && gpuPersonAt(event.clientX, event.clientY)) { event.preventDefault(); return; }
          if (target.closest(".flow-person")) {
            event.preventDefault();
            return;
          }
          if (narrow || (!props.onExport && !props.onImport) || !target.closest(".react-flow__pane")) return;
          event.preventDefault();
          const bounds = container.current?.getBoundingClientRect();
          if (!bounds) return;
          setContextMenu({
            x: Math.max(8, Math.min(event.clientX - bounds.left, bounds.width - 205)),
            y: Math.max(8, Math.min(event.clientY - bounds.top, bounds.height - (props.onImport ? 110 : 70))),
          });
        }}
        aria-label="Полотно древа. Для выхода из полного экрана дважды коснитесь фона или нажмите Назад."
      >
        {screen.fullscreen && <MemberPreviewExit />}
        {!problem && (layoutBusy || !initialCameraReady || growthPreparing) && (
          <div className="tree-preparation-status" role="status">
            <span className="archive-loader-ring" aria-hidden="true" />
            <span>{layoutBusy || !ready || growthPreparing
              ? optimizingLayout || loadingPhase === "calculating"
                ? "Расставляем карточки и связи…" : "Загружаем расположение древа…"
              : "Подготавливаем вид древа…"}</span>
          </div>
        )}
        <div className={`tree-mode-bar${props.assistantFilter ? " has-assistant-filter" : ""}`}>
          {narrow ? (
            <button
              type="button"
              className="tree-mode-switch"
              role="switch"
              aria-label="Древо / Хронология"
              aria-checked={timelineActive}
              disabled={growthLocked || layoutBusy}
              title={activeFanAnchor || timelineActive ? "Переключить на древо" : "Переключить на хронологию"}
              onClick={() => switchMode(activeFanAnchor || timelineActive ? "generations" : "timeline")}
            >
              {timelineActive ? (
                <ChartNoAxesGantt size={18} aria-hidden="true" />
              ) : (
                <TreeDeciduous size={18} aria-hidden="true" />
              )}
              <span>{timelineActive ? "Хронология" : "Древо"}</span>
              <ArrowLeftRight size={14} aria-hidden="true" />
            </button>
          ) : (
            <div className="segmented" aria-label="Представление древа">
              <button
                aria-pressed={!activeFanAnchor && mode === "generations"}
                disabled={growthLocked || layoutBusy}
                onClick={() => switchMode("generations")}
              >
                Древо
              </button>
              <button
                aria-pressed={timelineActive}
                disabled={growthLocked || layoutBusy}
                onClick={() => switchMode("timeline")}
              >
                Хронология
              </button>
            </div>
          )}
          {props.assistantFilter ? (
            <ArchiveSummary people={family.people} selectedCount={visible.size} busy={layoutBusy} />
          ) : !narrow && (
            (savingGenerationPreferences || anchorNotice) && !problem ? (
              <div className="tree-notice tree-anchor-notice" role="status" aria-label="Уведомление древа"
                title={savingGenerationPreferences ? "Сохраняем вид древа…" : anchorNotice}>
                {savingGenerationPreferences ? "Сохраняем вид древа…" : anchorNotice}
              </div>
            ) : <ArchiveSummary people={family.people} busy={layoutBusy} />
          )}
          {props.assistantFilter && !narrow && (savingGenerationPreferences || anchorNotice) && !problem && (
            <div className="tree-notice tree-anchor-notice" role="status" aria-label="Уведомление древа"
              title={savingGenerationPreferences ? "Сохраняем вид древа…" : anchorNotice}>
              {savingGenerationPreferences ? "Сохраняем вид древа…" : anchorNotice}
            </div>
          )}
          {!!family.links?.length && (
            <button
              className="tree-extra-toggle"
              aria-label="Доп. связи"
              aria-pressed={extraVisible}
              disabled={growthLocked || layoutBusy}
              onClick={() => setExtraVisible((v) => !v)}
              title="Крёстные, усыновление, опека и другие дополнительные связи"
            >
              {narrow && <Link2 size={19} aria-hidden="true" />}
              <span>Доп. связи</span>
            </button>
          )}
          {narrow && props.comparisonAction}
          {fragment.active && <div className="tree-fragment-status" role="region" aria-label="Фрагмент большого древа">
            <span>{props.assistantFilter ? "Фрагмент древа" : `Фрагмент: ${visible.size} из ${family.people.length}`}</span>
            <button type="button" onClick={fragment.showAll}>Полный обзор</button>
          </div>}
          {generationAnchor && !activeFanAnchor && (
            <div
              className="tree-family-row tree-generation-status"
              role="status"
              aria-label="Опорный человек"
              aria-busy={savingGenerationPreferences}
            >
              <div className="tree-family-tools">
                <span
                  className={`tree-family-name${narrow && anchorNotice ? " tree-anchor-notice-mobile-inline" : ""}`}
                  title={narrow && anchorNotice ? anchorNotice : `Опорный: ${fullName(generationAnchor)}`}
                >
                  <GitBranch size={15} aria-hidden="true" />
                  <span>{narrow && anchorNotice ? anchorNotice : `Опорный: ${fullName(generationAnchor)}`}</span>
                </span>
                {!props.assistantFilter && <span className="tree-family-count">
                  {visible.size} из {family.people.length}
                </span>}
                {shareAnchorId && props.onShare && <button
                  type="button" className="tree-family-share"
                  aria-label="Поделиться" title="Поделиться"
                  onClick={() => props.onShare!(shareAnchorId, [...visible])}>
                  <Share2 size={15} aria-hidden="true" />
                  {!narrow && <span>Поделиться</span>}
                </button>}
                {props.onResetGenerations && <button type="button"
                  className="tree-family-reset"
                  disabled={savingGenerationPreferences}
                  aria-label="Снять ограничения поколений"
                  title="Снять ограничения поколений"
                  onClick={() => { void resetGenerations(); }}>
                  <RotateCcw size={16} aria-hidden="true" />
                </button>}
              </div>
            </div>
          )}
          {props.assistantFilter && (
            <div
              className="tree-family-tools tree-filter-status"
              role="status"
              aria-label={props.assistantFilter.label}
              title={props.assistantFilter.label}
            >
              {props.assistantFilter.label !== "Выборка" && <span className="tree-filter-label">
                {props.assistantFilter.label}
              </span>}
              <button
                type="button"
                aria-label="Всё древо"
                title="Сбросить фильтр и показать всё древо"
                onClick={() => {
                  props.onClearAssistantFilter?.();
                  familyView.showAll();
                }}
              >
                {narrow ? <RotateCcw size={19} aria-hidden="true" /> : "Всё древо"}
              </button>
            </div>
          )}
          {family.people.length > 0 &&
            !props.restricted &&
            !props.assistantFilter && (
            <FamilyViewTools
              compact={narrow}
              onShare={
                (!generationAnchor || activeFanAnchor) && root && shareAnchorId && props.onShare
                  ? () => props.onShare!(shareAnchorId, [...visible])
                  : undefined
              }
                anchor={
                  activeFanAnchor
                    ? peopleMap.get(activeFanAnchor)
                    : familyRoot
                      ? peopleMap.get(familyRoot)
                      : undefined
                }
              selected={peopleMap.get(selected[0])}
              count={visible.size}
              total={family.people.length}
              changed={
                familyView.mode === "family"
                  ? familyView.expanded.size > 0
                  : collapsed.size > 0
              }
              mode={familyView.mode}
              onFamily={() => prepareView({ kind: "family", anchorId: selected[0] || familyView.anchor || familyView.defaultAnchor })}
              onCommon={() => prepareView({ kind: "common", anchorId: selected[0] || familyView.anchor || familyView.defaultAnchor })}
              onFan={() => prepareView({ kind: "fan", anchorId: selected[0] || root || familyView.defaultAnchor })}
              fanActive={!!activeFanAnchor}
              onChronicle={props.onChronicle}
              onAll={() => {
                setFanRevealing(false);
                if (!activeFanAnchor && fragment.active) fragment.showAll();
                props.onClearAssistantFilter?.();
                const target = selected[0] || activeFanAnchor || root;
                const sameFanPerson = !!activeFanAnchor && canRestoreFan(target, mode, "all");
                if (!sameFanPerson) rememberContext();
                setFanAnchor(null);
                familyView.showAll();
                if (!activeFanAnchor) clearFanReturn();
                leaveFan(target, mode, "all");

              }}
              onReset={() => {
                resetContext();
                familyView.reset();
              }}
            />
          )}
          {narrow && depthEnabled && <div className="tree-spatial-toolbar-slot is-mobile" ref={setDepthToolbarHost} />}
          {narrow && preferencesAction}
        </div>
        {!narrow && (props.comparisonAction || preferencesAction || depthEnabled || flatTree) && (
          <div className="tree-display-actions">
            {props.comparisonAction}
            {depthEnabled && <div className="tree-spatial-toolbar-slot" ref={setDepthToolbarHost} />}
            {flatTree && desktopEditing && <button type="button" className="tree-preferences-trigger" aria-label="Ручная расстановка карточек"
              title="Ручная расстановка карточек" aria-pressed={manual.active} disabled={!manualAvailable}
              onClick={() => manual.setEnabled(!manual.enabled)}><MoveHorizontal size={19} aria-hidden="true" /></button>}
            {preferencesAction}
          </div>
        )}
        {manual.active && <section className="tree-manual-tools" aria-label="Ручная расстановка">
          <strong>Расстановка для печати</strong>
          <p>Перетаскивайте карточки по горизонтали. Супруги двигаются вместе. ← → — сдвиг, Shift — точнее.</p>
          <div>
            <button type="button" aria-label="Отменить сдвиг карточки" title="Отменить сдвиг" disabled={!manual.canUndo} onClick={manual.undo}><Undo2 size={16} aria-hidden="true" /></button>
            <button type="button" disabled={!manual.changed} onClick={manual.reset}>Сбросить</button>
            <button type="button" onClick={() => manual.setEnabled(false)}>Готово</button>
          </div>
        </section>}
        <div className="tree-flow-plane">
        {activeFanAnchor && (
          <FanChart
            family={fanFamily}
            anchorId={activeFanAnchor}
            selected={selected}
            onChoose={actions.choose}
          />
        )}
          <ReactFlow<PersonNodeType | HouseholdNodeType, RelationshipEdgeType>
          style={activeFanAnchor ? { opacity: 0, visibility: "hidden", pointerEvents: "none" } : undefined}
          aria-hidden={!!activeFanAnchor}
          inert={activeFanAnchor ? true : undefined}
          proOptions={{ hideAttribution: true }}
            nodes={mode === "timeline" || depthEnabled ? emptyFlowNodes : flowNodes}
            edges={mode === "timeline" || depthEnabled ? emptyFlowEdges : flowEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          connectionMode={ConnectionMode.Loose}
          onConnectStart={() => setConnecting(true)}
          onConnect={connect}
          onConnectEnd={(event, state) => {
            setConnecting(false);
            if (
              !props.canEdit ||
              props.allowDragConnect === false ||
              props.busy ||
              state.isValid ||
              !state.fromNode ||
              state.toNode ||
              !(event.target as Element)?.closest(".react-flow__pane")
            )
              return;
            const point =
              "changedTouches" in event ? event.changedTouches[0] : event;
            const box = container.current?.getBoundingClientRect();
            if (!box || !point) return;
            const handle = state.fromHandle?.id;
            setCreateAt({
                id:
                  occurrencePeople.get(state.fromNode.id) || state.fromNode.id,
              type: relativeAtHandle(handle, reverse),
              x: Math.max(
                10,
                Math.min(box.width - 240, point.clientX - box.left),
              ),
              y: Math.max(
                65,
                Math.min(box.height - 85, point.clientY - box.top),
              ),
            });
          }}
          onReconnect={(edge, c) => {
            if (edge.data && c.source && c.target)
              onConnect({
                from: occurrencePeople.get(c.source) || c.source,
                to: occurrencePeople.get(c.target) || c.target,
                type: edge.data.connection.type,
                original: edge.data.connection,
                note: edge.data.connection.note,
                twinKind: edge.data.connection.twinKind,
                sources: edge.data.connection.sources,
                confidence: edge.data.connection.confidence,
              });
          }}
          onReconnectStart={() => setConnecting(true)}
          onReconnectEnd={() => setConnecting(false)}
          onEdgeClick={(_, e) => {
            if (e.data) e.data.onSelect(e.data.connection);
          }}
          onPaneClick={(event) => {
            if (gpuActive && gpuMoving()) return;
            if (distantScene || gpuActive) {
              const bounds = container.current?.getBoundingClientRect();
              const hit = bounds && hitDistantScene(nodes, displayEdges,
                flow.getViewport(), {
                  x: event.clientX - bounds.left,
                  y: event.clientY - bounds.top,
                });
              if (hit?.node) {
                actions.choose(hit.node.data.person.id, event.shiftKey);
                return;
              }
              if (hit?.edge?.data) {
                hit.edge.data.onSelect(hit.edge.data.connection);
                return;
              }
            }
            if (screen.fullscreen) {
              const now = performance.now();
              const last = lastPaneTap.current;
              if (
                now - last.time < 350 &&
                  Math.hypot(event.clientX - last.x, event.clientY - last.y) <
                    30
              ) {
                screen.exit();
                lastPaneTap.current = { time: 0, x: 0, y: 0 };
              } else
                lastPaneTap.current = {
                  time: now,
                  x: event.clientX,
                  y: event.clientY,
                };
              return;
            }
            setEdgeChoices([]);
            props.onClear();
          }}
          nodesDraggable={false}
          nodesConnectable={
            props.canEdit && props.allowDragConnect !== false && !props.busy
          }
          nodesFocusable={false}
          edgesReconnectable={
            props.canEdit && props.allowDragConnect !== false && !props.busy
          }
          deleteKeyCode={null}
          panOnScroll={!cameraLocked}
          zoomOnScroll={false}
          zoomOnPinch={!cameraLocked}
          zoomOnDoubleClick={!cameraLocked && !screen.fullscreen}
          selectionKeyCode={null}
          selectionOnDrag={false}
          panOnDrag={cameraLocked ? false : [0, 1]}
          minZoom={MIN_TREE_ZOOM}
          maxZoom={1.8}
          // Culling uses final coordinates, not the CSS-interpolated position.
          // Small views keep moving nodes mounted across the viewport edge.
          // Large transitions keep DOM work bounded to the current viewport.
          onlyRenderVisibleElements={
            gpuActive || distantScene || family.people.length >= 500 || renderedNodes.length >= 500 || (
              !layoutSettling && (!growing || displayNodes.length > 500) &&
              !(distantZoom && displayNodes.length <= 2000)
            )
          }
          fitView={false}
          fitViewOptions={{ maxZoom: 1, padding: 0.25 }}
          ariaLabelConfig={{
            "controls.zoomIn.ariaLabel": "Увеличить",
            "controls.zoomOut.ariaLabel": "Уменьшить",
            "controls.fitView.ariaLabel": "Показать древо",
            "edge.a11yDescription.default":
              "Нажмите Enter для выбора связи. Изменить участников можно в правой панели.",
          }}
          onMoveEnd={(_, camera) => rememberViewport(camera)}
        >
          {props.canEdit && !narrow && !depthEnabled && (
            <Panel position="bottom-left" className="flow-add-tools">
              <button type="button" onClick={props.onAdd} disabled={props.busy || canvasInputLocked}>
                <Plus size={18} aria-hidden="true" />
                Человек
              </button>
              <button
                onClick={props.onLink}
                disabled={canvasInputLocked}
                title="Связать последовательным выбором двух карточек"
              >
                <Link2 size={18} />
                Связь
              </button>
            </Panel>
          )}
          {narrow ? (
            <Panel position="bottom-right" className="flow-fullscreen-tools">
              <button
                disabled={cameraLocked}
                onClick={() => void fitTree({ padding: 0.2, maxZoom: 1 })}
                aria-label="Вписать видимую часть древа"
                title="Показать древо целиком"
              >
                <Scan size={20} />
              </button>
              <button
                onClick={screen.enter}
                aria-label="Развернуть на весь экран"
                title="На весь экран · выход двойным тапом по фону или кнопкой Назад"
              >
                <Maximize2 size={20} />
              </button>
            </Panel>
          ) : (
            <TreeCameraTools selected={selected} disabled={cameraLocked} fitTree={fitTree}
              onFocusSelected={() => {
                if (depthEnabled && selected[0]) { depth.choose(selected[0]); returnToPerson(selected[0]); }
                else void focusSelected();
              }} />
          )}
        </ReactFlow>
        {gpuEligible && (
          <TreeGpuScene key={gpuScope}
            visible={gpuActive && !activeFanAnchor} suspended={!!activeFanAnchor} immediate={manual.active}
            nodes={nodes} edges={gpuEdges} households={overviewHouseholds} width={canvasWidth} height={canvasHeight}
            hovered={gpuHovered} focused={gpuFocused} relationLabel={actions.relationLabel}
            onReady={gpuReady} onFailure={gpuFailure} />
        )}
        {flatTree && !gpuActive && (
          <DistantPortraits
            nodes={nodes}
            households={overviewHouseholds}
            edges={canvasEdges}
            fullScene={overviewAvailable || progressiveCanvasIntro}
            width={canvasWidth}
            height={canvasHeight}
            growing={growing}
            growthStarted={growthStarted}
            growthDelays={growthDelays}
            cameraReady={initialCameraReady}
          />
        )}
        </div>
        {depthEnabled && <TreeDepthLayers people={currentPeople} layoutPeople={depthPeople} unions={renderFamily.unions}
          toolbarHost={depthToolbarHost}
          active={depth.front} selected={selected} ready={ready && initialCameraReady} onProfile={actions.choose} onSelect={actions.selectOnly}
          cameraRef={depthCameraRef} collapsed={collapsed} onCollapse={actions.collapse} onFallback={onDepthUnavailable}
          fullscreen={screen.fullscreen} onFullscreen={screen.fullscreen ? screen.exit : screen.enter}
          focusToken={fragment.focus?.token || (effectivePersonFocus?.ids.length === 1 ? effectivePersonFocus.token : undefined)}
          anchorId={depth.anchorId} geometry={geometry} disabled={growthLocked}
          onChoose={(id) => {
            if (fragment.active && currentPeople.has(id)) {
              void chooseFragmentPerson(id);
              return;
            }
            if (depth.choose(id)) {
              setIntroCameraFinished(true); setManualCameraOverride(true);
              clearRestoreViewport(); returnToPerson(id);
            }
          }}
          />}
        {!activeFanAnchor && (
          <TreeEdgeChoices
          choices={edgeChoices}
          peopleMap={peopleMap}
          connections={connections}
          closeRef={choiceClose}
          onClose={() => setEdgeChoices([])}
          onSelect={onEdge}
        />
        )}
        {!activeFanAnchor && (
          <TreeCreateAt
          draft={props.canEdit ? createAt : null}
          busy={props.busy}
          personName={createAt ? peopleMap.get(createAt.id)?.name : undefined}
          onAdd={props.onAddRelative}
          onClose={() => setCreateAt(null)}
        />
        )}
        {!activeFanAnchor && mode === "timeline" && (
          <>
            <HorizontalTimeline
              people={timelinePeople}
              selected={selected}
              focus={effectivePersonFocus}
              onChoose={actions.choose}
            />
            {narrow && !screen.fullscreen && (
              <div className="timeline-fullscreen-tools flow-fullscreen-tools">
                <button
                  type="button"
                  onClick={screen.enter}
                  aria-label="Развернуть на весь экран"
                  title="На весь экран · выход двойным тапом по фону или кнопкой Назад"
                >
                  <Maximize2 size={20} />
                </button>
              </div>
            )}
          </>
        )}
        {narrow && (!generationAnchor || activeFanAnchor) && (savingGenerationPreferences || anchorNotice) && !problem && (
          <div className="tree-notice tree-anchor-notice-mobile" role="status">
            {savingGenerationPreferences ? "Сохраняем вид древа…" : anchorNotice}
          </div>
        )}
        {!activeFanAnchor && problem && (
          <div className="tree-notice" role="alert">
            {problem}
          </div>
        )}
        {!family.people.length && (
          <div className="flow-empty">
            <GitBranch size={48} strokeWidth={1} />
            <h1>С чего начинается ваша история?</h1>
            <p>Добавьте человека, а затем его родителей, детей и близких.</p>
            {props.canEdit && (
              <div className="flow-empty-actions">
                {props.onAddSelf && (
                  <button className="primary-action" onClick={props.onAddSelf}>
                    <Plus size={18} />
                    Добавить себя
                  </button>
                )}
                <button
                  className={props.onAddSelf ? "flow-empty-secondary" : "primary-action"}
                  onClick={props.onAdd}
                >
                  <Plus size={18} />
                  Добавить первого человека
                </button>
                {props.onRename && (
                  <button className="flow-empty-rename" onClick={props.onRename}>
                    Назвать древо
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {contextMenu && !narrow && (
          <div className="tree-context-menu" role="menu" aria-label="Действия с древом"
            style={{ left: contextMenu.x, top: contextMenu.y }}>
              {props.onExport && <button type="button" role="menuitem" onClick={() => {
                props.onExport?.();
                setContextMenu(null);
              }}>
                <Download size={16} aria-hidden="true" /> Экспорт древа
              </button>}
              {props.onImport && <button type="button" role="menuitem" onClick={() => {
                props.onImport?.();
                setContextMenu(null);
              }}>
                <Upload size={16} aria-hidden="true" /> Импорт
              </button>}
          </div>
        )}
      </div>
      </TreePublicationProvider>
    </TreeActions.Provider>
  );
});
export const TreeCanvas = memo(function TreeCanvas({
  ref,
  ...props
}: Props & { ref?: Ref<TreeCanvasHandle> }) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} ref={ref} />
    </ReactFlowProvider>
  );
});
