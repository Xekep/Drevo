import { Component, lazy, Suspense, type ReactNode } from "react";
import { branchRootKey } from "../domain/access.ts";
import type { ArchiveUser, Family, Person } from "../domain";
import type { ArchiveView } from "../domain/archive-routes";
import { ArchiveLoading } from "./archive-loading";
import { loadLazyModule } from "./lazy-section-recovery";
import { memberPreviewAt } from "../domain/archive-context";
import type { GalleryPage, GalleryQuery } from "../domain/archive-view-projection";
import type { FamilyInsights } from "../domain/family-insights";

const PeopleCatalog = lazy(() =>
  loadLazyModule(async () => {
    const module = await import("./people-catalog");
    return { default: module.PeopleCatalog };
  }, "people"),
);
const FamiliesCatalog = lazy(() =>
  loadLazyModule(async () => {
    const module = await import("./families-catalog");
    return { default: module.FamiliesCatalog };
  }, "families"),
);
const Gallery = lazy(() =>
  loadLazyModule(async () => {
    const module = await import("./gallery");
    return { default: module.Gallery };
  }, "gallery"),
);
const DocumentsCatalog = lazy(() =>
  loadLazyModule(async () => {
    const module = await import("./documents-catalog");
    return { default: module.DocumentsCatalog };
  }, "documents"),
);
const PlacesMap = lazy(() =>
  loadLazyModule(() => import("./places-map"), "places"),
);
const InsightsPage = lazy(() =>
  loadLazyModule(() => import("./insights-page"), "insights"),
);
const ArchiveQualityPage = lazy(() =>
  loadLazyModule(() => import("./archive-quality-page"), "quality"),
);
const ResearchResourcesPage = lazy(() =>
  loadLazyModule(() => import("./research-resources-page"), "resources"),
);

type Props = {
  view: ArchiveView;
  family: Family;
  people: Person[];
  query: string;
  user: ArchiveUser | null;
  canEdit: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  mayEdit: boolean;
  busy: boolean;
  loadingDetails: boolean;
  insights?: FamilyInsights;
  loadGallery?: (query: GalleryQuery) => Promise<GalleryPage>;
  galleryGeneration?: number;
  revision?: number;
  detailsError?: string;
  onRetryDetails?: () => void;
  save: (family: Family) => Promise<Family>;
  onPerson: (id: string) => void;
  onQuality: () => void;
  onReveal: (ids: string[], groupId: string) => void;
  onPhoto: (id: string, photoIds?: string[]) => void;
  onAddPhoto: () => void;
  onChronicle?: (personId: string) => void;
  onDropPhoto: (file: File) => void;
  documentPersonFilter: string | null;
  documentId: string | null;
  documentPage?: number;
  onSelectDocument: (id: string | null) => void;
  onClearDocumentFilter: () => void;
  personFilter: string | null;
  yearFilter: string | null;
  onSelectPhotoAlbum: (
    personId: string | null,
    year: string | null,
    replace?: boolean,
  ) => void;
};

type BoundaryProps = { children: ReactNode };
type BoundaryState = { failed: boolean };

class SectionErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Не удалось открыть раздел архива", error);
  }

  render() {
    if (this.state.failed)
      return (
        <div className="archive-status" role="alert">
          <h1>Раздел не открылся</h1>
          <p>
            Приложение могло обновиться или файл раздела не загрузился. Обновите
            страницу и повторите переход.
          </p>
          <button
            className="primary-action"
            type="button"
            onClick={() => window.location.reload()}
          >
            Обновить страницу
          </button>
        </div>
      );
    return this.props.children;
  }
}

export function ArchiveSection(props: Props) {
  if (
    props.loadingDetails &&
    ["gallery", "places", "insights", "quality"].includes(props.view)
  )
    return props.detailsError ? (
      <main className="archive-status" role="alert">
        <p>{props.detailsError}</p>
        <button type="button" onClick={props.onRetryDetails}>
          Повторить загрузку
        </button>
      </main>
    ) : (
      <ArchiveLoading />
    );
  let content: ReactNode = null;
  if (props.view === "list")
    content = (
      <PeopleCatalog
        key={`${props.user?.id}:${props.user?.role}:${props.user?.treeAccess}:${props.user?.personId}:${branchRootKey(props.user?.branchRootIds)}:${props.user?.approved}`}
        people={props.people}
        query={props.query}
        onSelect={props.onPerson}
        revision={props.revision || 0}
        personal={!!props.user?.approved && !memberPreviewAt(window.location.pathname)}
      />
    );
  else if (props.view === "places")
    content = (
      <PlacesMap
        family={props.family}
        user={props.user}
        canEdit={props.canEdit}
        busy={props.busy}
        save={props.save}
        onPerson={props.onPerson}
        onPhoto={props.onPhoto}
      />
    );
  else if (props.view === "families")
    content = (
      <FamiliesCatalog
        people={props.people}
        onPerson={props.onPerson}
        onReveal={props.onReveal}
      />
    );
  else if (props.view === "gallery")
    content = (
      <Gallery
        key={props.personFilter ? `person:${props.personFilter}` : "all"}
        family={props.family}
        canEdit={props.canEdit}
        mayEdit={props.mayEdit}
        loadPage={props.loadGallery}
        dataGeneration={props.galleryGeneration}
        onAdd={props.onAddPhoto}
        onDropPhoto={props.onDropPhoto}
        onOpen={props.onPhoto}
        personFilter={props.personFilter}
        yearFilter={props.yearFilter}
        onSelectAlbum={props.onSelectPhotoAlbum}
        onChronicle={props.onChronicle}
      />
    );
  else if (props.view === "documents")
    content = (
      <DocumentsCatalog
        key={props.documentPersonFilter ?? ""}
        onClearDocumentFilter={props.onClearDocumentFilter}
        mayEdit={props.mayEdit}
        allowUnlinked={props.documentPersonFilter === null}
        personFilter={props.documentPersonFilter}
        documentId={props.documentId}
        documentPage={props.documentPage}
        onSelectDocument={props.onSelectDocument}
        people={props.people}
        onDirtyChange={props.onDirtyChange}
      />
    );
  else if (props.view === "insights")
    content = (
      <InsightsPage
        family={props.family}
        loadingDetails={props.loadingDetails}
        onPerson={props.onPerson}
        onQuality={props.onQuality}
        computedInsights={props.insights}
      />
    );
  else if (props.view === "resources") content = <ResearchResourcesPage />;
  else if (props.view === "quality")
    content = (
      <ArchiveQualityPage
        family={props.family}
        loadingDetails={props.loadingDetails}
        onPerson={props.onPerson}
      />
    );

  if (!content) return null;
  return (
    <SectionErrorBoundary key={props.view}>
      <Suspense fallback={<ArchiveLoading />}>{content}</Suspense>
    </SectionErrorBoundary>
  );
}
