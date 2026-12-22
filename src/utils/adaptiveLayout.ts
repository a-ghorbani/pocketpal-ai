import type {
  DisplayRegion,
  DisplayRegions,
} from '../specs/NativeDisplayRegions';

/** Height of a row of header buttons. */
export const HEADER_ROW_HEIGHT = 44;
/** A header button standing in the status column, lined up with the clock. */
export const RAIL_BUTTON_SIZE = 48;
export const RAIL_BUTTON_GAP = 12;
export const RAIL_EDGE_MARGIN = 24;
// The status items leave this much free on the inner side of their column.
const RAIL_INNER_SPACE = 8;
export const SIDEBAR_WIDTH = 320;

/** Longest comfortable line for a conversation, then for forms and lists. */
export const CHAT_MAX_WIDTH = 680;
export const CONTENT_MAX_WIDTH = 640;
export const SHEET_MAX_WIDTH = 640;
export const SNACKBAR_MAX_WIDTH = 576;
const DIALOG_MAX_WIDTH = 440;

// A sidebar stays open from the "expanded" width class up, but not in the
// short window of a phone held sideways.
const WIDE_MIN_WIDTH = 840;
const WIDE_MIN_HEIGHT = 480;
const SHORT_MAX_HEIGHT = 720;

// Room above the title where the status items stand beside it, not over it.
const RAIL_HEADER_TOP = 18;
// The status items of a row are centred this far above its bottom edge.
const BAND_ROW_BOTTOM = 12;
const FOLD_MARGIN = 8;
const DIALOG_SIDE_MARGIN = 16;

interface Size {
  width: number;
  height: number;
}

interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface SideMargins {
  left: number;
  right: number;
}

export interface HeaderLayout {
  height: number;
  /** Space above the row of header buttons. */
  top: number;
  /** Space the status items take in that row. */
  left: number;
  right: number;
}

export interface StatusRail {
  side: 'left' | 'right';
  width: number;
  /** Where the column is free for header buttons. */
  top: number;
}

/** Where a half-open window bends, and where its two pages begin and end. */
export interface Crease {
  /** Across the window like a laptop's, or down it like the spine of a book. */
  runs: 'across' | 'down';
  start: number;
  end: number;
}

export interface DialogLayout extends SideMargins {
  width: number;
  /** Margin inside the safe area that brings a dialog below the crease. */
  top: number;
  /** Height of the page the dialog is on. */
  pageHeight: number;
}

export interface SheetLayout {
  /** Keep a bottom sheet readable and off the crease. */
  margins: SideMargins;
  /** Keeps the content of a tall sheet clear of the status items. */
  inset: SideMargins;
  /** The tallest sheet that stays below the status items. */
  clearHeight: number;
}

export interface AdaptiveLayout {
  window: Size;
  /** Too short for the spacing of a regular phone screen. */
  isShort: boolean;
  /** The window has room for the sidebar next to the screen. */
  isWide: boolean;
  /** Width taken by the permanent sidebar, 0 when there is none. */
  sidebarWidth: number;
  /** Width left to the screen. */
  paneWidth: number;
  /** Safe area on each side of the screen, once the sidebar has its own. */
  paneInsets: SideMargins;
  /**
   * The same for a bar at the bottom of the screen. It may use the status
   * column unless the camera is down there.
   */
  bottomInsets: SideMargins;
  /** The status items stand in a column: header buttons go below them. */
  rail: StatusRail | null;
  /** Set when the header has to be laid out around the status items. */
  header: HeaderLayout | null;
  /** Set while the window is half open. */
  crease: Crease | null;
  sheet: SheetLayout;
  /** Width of a dialog, and the margins that centre it where it is in view. */
  dialog: DialogLayout;
}

// The safe area gives the whole side away when the status items stand in a
// column, and the whole top when they sit in a row.
const findRail = (
  window: Size,
  insets: Insets,
  {status}: DisplayRegions,
): StatusRail | null => {
  if (!status) {
    return null;
  }
  const onLeft = status.x <= 0 && insets.left >= status.width;
  const onRight =
    status.x + status.width >= window.width && insets.right >= status.width;
  if (!onLeft && !onRight) {
    return null;
  }
  return {
    side: onLeft ? 'left' : 'right',
    width: status.width,
    top:
      status.y <= 0
        ? status.height
        : insets.top +
          RAIL_HEADER_TOP +
          (HEADER_ROW_HEIGHT - RAIL_BUTTON_SIZE) / 2,
  };
};

const findHeader = (
  window: Size,
  insets: Insets,
  {status}: DisplayRegions,
  rail: StatusRail | null,
): HeaderLayout | null => {
  if (rail) {
    return {
      height: insets.top + RAIL_HEADER_TOP + HEADER_ROW_HEIGHT,
      top: insets.top + RAIL_HEADER_TOP,
      left: 0,
      right: 0,
    };
  }
  const rowTop = insets.top - BAND_ROW_BOTTOM - HEADER_ROW_HEIGHT;
  if (
    !status ||
    status.y > 0 ||
    status.width > window.width / 2 ||
    insets.top < status.height ||
    rowTop < 0
  ) {
    return null;
  }
  const atRight = status.x + status.width / 2 > window.width / 2;
  return {
    height: insets.top,
    top: rowTop,
    left: atRight ? 0 : status.x + status.width,
    right: atRight ? window.width - status.x : 0,
  };
};

const findCrease = ({fold}: DisplayRegions): Crease | null => {
  if (!fold) {
    return null;
  }
  return fold.width > fold.height
    ? {runs: 'across', start: fold.y, end: fold.y + fold.height}
    : {runs: 'down', start: fold.x, end: fold.x + fold.width};
};

// Leaves out a region that belongs to another size of the window.
const within = (window: Size, region: DisplayRegion | null) =>
  region &&
  region.x + region.width <= window.width + 1 &&
  region.y + region.height <= window.height + 1
    ? region
    : null;

const centred = (available: number, maxWidth: number) =>
  Math.max(0, (available - maxWidth) / 2);

const findSheet = (
  window: Size,
  {status}: DisplayRegions,
  rail: StatusRail | null,
  page: {start: number; end: number} | null,
): SheetLayout => {
  const gutter = centred(window.width, SHEET_MAX_WIDTH);
  const margins = page
    ? {
        left: page.start + FOLD_MARGIN,
        right: window.width - page.end + FOLD_MARGIN,
      }
    : {left: gutter, right: gutter};
  const inset = {left: 0, right: 0};

  if (rail && status && status.y > 0) {
    // The camera is in a bottom corner, where every sheet would meet it.
    margins[rail.side] = Math.max(margins[rail.side], rail.width);
  } else if (rail && margins[rail.side] < rail.width) {
    inset[rail.side] = rail.width - RAIL_INNER_SPACE - margins[rail.side];
    return {margins, inset, clearHeight: window.height - rail.top};
  }
  return {margins, inset, clearHeight: Infinity};
};

/**
 * React Native mirrors `left` and `right` styles in a right-to-left language,
 * so the values returned here are mirrored too. Only iOS reports regions, and
 * the app always reads from left to right there.
 */
export const computeAdaptiveLayout = (
  window: Size,
  safeArea: Insets,
  reported: DisplayRegions,
  {sidebarHidden, isRTL}: {sidebarHidden: boolean; isRTL: boolean},
): AdaptiveLayout => {
  const regions = {
    status: within(window, reported.status),
    fold: within(window, reported.fold),
  };
  const insets = isRTL
    ? {...safeArea, left: safeArea.right, right: safeArea.left}
    : safeArea;
  const rail = findRail(window, insets, regions);
  const crease = findCrease(regions);
  const spine = crease?.runs === 'down' ? crease : null;
  const middle = spine && (spine.start + spine.end) / 2;

  const isWide =
    window.width >= WIDE_MIN_WIDTH && window.height >= WIDE_MIN_HEIGHT;
  const sidebarWidth = isWide && !sidebarHidden ? (middle ?? SIDEBAR_WIDTH) : 0;

  // Sheets and dialogs take the page without the status items.
  const pageIsRight = rail?.side === 'left';
  const page =
    middle === null
      ? null
      : pageIsRight
        ? {start: middle, end: window.width}
        : {start: 0, end: middle};

  // System alerts stand on that page too, or on the one that lies flat.
  const dialogLeft = pageIsRight ? (spine?.end ?? rail.width) : 0;
  const dialogEnd = pageIsRight
    ? window.width
    : (spine?.start ?? window.width - (rail?.width ?? 0));
  const flatPage = crease?.runs === 'across' ? crease.end : null;

  const paneInsets = {
    left:
      sidebarWidth > 0
        ? 0
        : insets.left - (rail?.side === 'left' ? RAIL_INNER_SPACE : 0),
    right: insets.right - (rail?.side === 'right' ? RAIL_INNER_SPACE : 0),
  };
  const columnIsFreeBelow = rail !== null && regions.status?.y === 0;

  return {
    window,
    isShort: window.height < SHORT_MAX_HEIGHT,
    isWide,
    sidebarWidth,
    paneWidth: window.width - sidebarWidth,
    paneInsets,
    bottomInsets: columnIsFreeBelow
      ? {...paneInsets, [rail.side]: 0}
      : paneInsets,
    rail,
    header: findHeader(window, insets, regions, rail),
    crease,
    sheet: findSheet(window, regions, rail, page),
    dialog: {
      width: Math.min(
        dialogEnd - dialogLeft - 2 * DIALOG_SIDE_MARGIN,
        DIALOG_MAX_WIDTH,
      ),
      left: dialogLeft,
      right: window.width - dialogEnd,
      top: flatPage === null ? 0 : flatPage - insets.top,
      pageHeight: window.height - (flatPage ?? 0),
    },
  };
};

/** Padding that keeps content inside the safe area and `maxWidth` wide. */
export const readableMargins = (
  {paneWidth, paneInsets}: Pick<AdaptiveLayout, 'paneWidth' | 'paneInsets'>,
  maxWidth: number,
): SideMargins => {
  const gutter = centred(
    paneWidth - paneInsets.left - paneInsets.right,
    maxWidth,
  );
  return {left: paneInsets.left + gutter, right: paneInsets.right + gutter};
};
