import {
  Table, proportional, useTablePagination, type ColumnWidth, type TablePlugin, type TableColumn,
} from '@astryxdesign/core/Table';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { useMemo, type ReactNode } from 'react';

export interface Column<T> {
  id: string;
  /** The column heading. A column with none, such as the row actions, names itself for screen readers with `srLabel`. */
  label?: string;
  srLabel?: string;
  /** `pixel(n)` for a fixed column, `proportional(n, { minWidth })` for one that shares what is left. */
  width?: ColumnWidth;
  align?: 'start' | 'center' | 'end';
  cell: (item: T) => ReactNode;
}

/**
 * A column that shares what is left of the row, in proportion to its minimum. Astryx scales every proportional column by the
 * largest minimum-to-weight ratio, so weights that follow the minimums keep a narrow window from growing a sideways scroll.
 */
export const fill = (minWidth: number): ColumnWidth => proportional(minWidth / 100, { minWidth });

export interface Paging {
  /** 1-based. `rows` are already this page's rows. */
  page: number;
  pageSize: number;
  /** How many rows there are across every page. */
  total: number;
  onPage: (page: number) => void;
  /** Names the "1–10 of 12" control for screen readers. */
  label: string;
}

type Row<T> = { id: string; item: T } & Record<string, unknown>;

/**
 * Every Admin list is one Astryx <Table>: `label` names it for assistive technology, `rows` are the rows to show now (the
 * page, when there is paging) and each `Column` draws one cell. The paging control appears only when there is more than one
 * page. `empty` stands in for the table when there are no rows.
 */
export function DataTable<T>({ label, rows, rowKey, columns, paging, empty }: {
  label: string;
  rows: T[];
  rowKey: (item: T) => string;
  columns: Column<T>[];
  paging?: Paging;
  empty?: ReactNode;
}) {
  const data = rows.map((item): Row<T> => ({ id: rowKey(item), item }));
  const naming = useMemo<TablePlugin<Row<T>>>(() => ({
    rowModel: 'flat',
    transformTable: (props) => ({ ...props, htmlProps: { ...props.htmlProps, 'aria-label': label } }),
  }), [label]);
  const pagination = useTablePagination<Row<T>>({
    page: paging?.page ?? 1,
    onPageChange: paging?.onPage ?? (() => undefined),
    totalItems: paging?.total ?? 0,
    pageSize: paging?.pageSize ?? 10,
    variant: 'count',
    align: 'end',
    label: paging?.label,
  });

  if (!rows.length && empty) return <>{empty}</>;

  const cells = columns.map((column): TableColumn<Row<T>> => ({
    key: column.id,
    header: column.label ?? <VisuallyHidden>{column.srLabel}</VisuallyHidden>,
    width: column.width,
    align: column.align,
    renderCell: ({ item }) => column.cell(item),
  }));
  const paged = paging != null && paging.total > paging.pageSize;

  return (
    <Table<Row<T>>
      data={data}
      columns={cells}
      idKey="id"
      density="balanced"
      hasHover
      rowIndexStart={paging ? (paging.page - 1) * paging.pageSize + 1 : 1}
      rowCount={paging?.total ?? rows.length}
      plugins={paged ? { naming, pagination } : { naming }}
    />
  );
}
