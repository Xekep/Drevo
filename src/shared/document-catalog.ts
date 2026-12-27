/** Версия привязана к фильтру и порядку результатов, независимо от размера страницы. */
export type DocumentCatalogPage<T> = {
  items: T[];
  total: number;
  version?: string;
};
