import type {DisplayRegions} from '../../specs/NativeDisplayRegions';
import {
  CHAT_MAX_WIDTH,
  computeAdaptiveLayout,
  readableMargins,
  SIDEBAR_WIDTH,
} from '../adaptiveLayout';

const none: DisplayRegions = {status: null, fold: null};
const insets = (top: number, right: number, bottom: number, left: number) => ({
  top,
  right,
  bottom,
  left,
});

// Measured on an iPhone Duo with iOS 27.1.
const duo = {
  closed: {
    window: {width: 466, height: 678},
    insets: insets(0, 84, 34, 0),
    regions: {status: {x: 382, y: 0, width: 84, height: 174}, fold: null},
  },
  closedCameraTopLeft: {
    window: {width: 678, height: 466},
    insets: insets(0, 0, 34, 84),
    regions: {status: {x: 0, y: 0, width: 84, height: 82}, fold: null},
  },
  closedCameraBottomRight: {
    window: {width: 678, height: 466},
    insets: insets(0, 84, 34, 0),
    regions: {status: {x: 594, y: 384, width: 84, height: 82}, fold: null},
  },
  openLandscape: {
    window: {width: 951, height: 669},
    insets: insets(0, 84, 34, 0),
    regions: {status: {x: 867, y: 0, width: 84, height: 124}, fold: null},
  },
  openPortrait: {
    window: {width: 669, height: 951},
    insets: insets(82, 0, 34, 0),
    regions: {status: {x: 525, y: 0, width: 144, height: 82}, fold: null},
  },
};
const halfOpenLandscape = {
  ...duo.openLandscape,
  regions: {
    ...duo.openLandscape.regions,
    fold: {x: 455.5, y: 0, width: 40, height: 669},
  },
};
const halfOpenPortrait = {
  ...duo.openPortrait,
  regions: {
    ...duo.openPortrait.regions,
    fold: {x: 0, y: 455.5, width: 669, height: 40},
  },
};

const layoutOf = (
  posture: {
    window: {width: number; height: number};
    insets: ReturnType<typeof insets>;
    regions: DisplayRegions;
  },
  options: {sidebarHidden?: boolean; isRTL?: boolean} = {},
) =>
  computeAdaptiveLayout(posture.window, posture.insets, posture.regions, {
    sidebarHidden: false,
    isRTL: false,
    ...options,
  });

describe('computeAdaptiveLayout', () => {
  describe('without reserved regions', () => {
    it('leaves a phone as it is', () => {
      const layout = layoutOf({
        window: {width: 393, height: 852},
        insets: insets(59, 0, 34, 0),
        regions: none,
      });

      expect(layout).toMatchObject({
        isWide: false,
        isShort: false,
        sidebarWidth: 0,
        paneWidth: 393,
        paneInsets: {left: 0, right: 0},
        rail: null,
        header: null,
        sheet: {
          margins: {left: 0, right: 0},
          inset: {left: 0, right: 0},
          clearHeight: Infinity,
        },
        dialog: {width: 361, left: 0, right: 0},
      });
      expect(readableMargins(layout, CHAT_MAX_WIDTH)).toEqual({
        left: 0,
        right: 0,
      });
    });

    it('keeps a phone held sideways out of the sidebar layout', () => {
      const layout = layoutOf({
        window: {width: 956, height: 440},
        insets: insets(0, 62, 21, 62),
        regions: none,
      });

      expect(layout).toMatchObject({isWide: false, sidebarWidth: 0});
      expect(layout.paneInsets).toEqual({left: 62, right: 62});
    });

    it('mirrors the safe area for a right-to-left language', () => {
      const phone = {
        window: {width: 800, height: 360},
        insets: insets(24, 0, 0, 40),
        regions: none,
      };

      expect(layoutOf(phone).paneInsets).toEqual({left: 40, right: 0});
      expect(layoutOf(phone, {isRTL: true}).paneInsets).toEqual({
        left: 0,
        right: 40,
      });
    });

    it('keeps the sidebar next to the screen on a tablet', () => {
      const tablet = {
        window: {width: 1194, height: 834},
        insets: insets(24, 0, 20, 0),
        regions: none,
      };

      expect(layoutOf(tablet)).toMatchObject({
        isWide: true,
        sidebarWidth: SIDEBAR_WIDTH,
        paneWidth: 1194 - SIDEBAR_WIDTH,
      });
      expect(layoutOf(tablet, {sidebarHidden: true})).toMatchObject({
        isWide: true,
        sidebarWidth: 0,
        paneWidth: 1194,
      });
    });

    it('ignores a camera that floats clear of the edges', () => {
      const layout = layoutOf({
        window: {width: 402, height: 874},
        insets: insets(62, 0, 34, 0),
        regions: {status: {x: 138, y: 14, width: 126, height: 37}, fold: null},
      });

      expect(layout.rail).toBeNull();
      expect(layout.header).toBeNull();
    });
  });

  describe('with the status items in a column', () => {
    it('puts the header buttons under them when the display is closed', () => {
      const layout = layoutOf(duo.closed);

      expect(layout.rail).toEqual({side: 'right', width: 84, top: 174});
      expect(layout.header).toEqual({height: 62, top: 18, left: 0, right: 0});
      expect(layout.paneInsets).toEqual({left: 0, right: 76});
      expect(layout.bottomInsets).toEqual({left: 0, right: 0});
      expect(layout.isShort).toBe(true);
    });

    it('follows the column to the left', () => {
      const layout = layoutOf(duo.closedCameraTopLeft);

      expect(layout.rail).toEqual({side: 'left', width: 84, top: 82});
      expect(layout.paneInsets).toEqual({left: 76, right: 0});
      expect(layout.dialog).toMatchObject({left: 84, right: 0});
    });

    it('starts at the top when the camera is in a bottom corner', () => {
      const layout = layoutOf(duo.closedCameraBottomRight);

      expect(layout.rail).toEqual({side: 'right', width: 84, top: 16});
      expect(layout.bottomInsets).toEqual({left: 0, right: 76});
      // Every sheet would meet the camera there, so it rises beside it.
      expect(layout.sheet).toEqual({
        margins: {left: 19, right: 84},
        inset: {left: 0, right: 0},
        clearHeight: Infinity,
      });
    });

    it('insets a sheet tall enough to reach them', () => {
      expect(layoutOf(duo.closed).sheet).toEqual({
        margins: {left: 0, right: 0},
        inset: {left: 0, right: 76},
        clearHeight: 504,
      });
    });

    it('centres a dialog in the space beside them', () => {
      expect(layoutOf(duo.closed).dialog).toEqual({
        width: 350,
        left: 0,
        right: 84,
        top: 0,
        pageHeight: 678,
      });
    });
  });

  describe('with the status items in a row', () => {
    it('shares the row with the header', () => {
      const layout = layoutOf(duo.openPortrait);

      expect(layout.rail).toBeNull();
      expect(layout.header).toEqual({height: 82, top: 26, left: 0, right: 144});
      expect(layout.paneInsets).toEqual({left: 0, right: 0});
    });
  });

  it('ignores regions left over from another size of the window', () => {
    const turned = {
      ...duo.openPortrait,
      regions: {
        status: {x: 807, y: 0, width: 144, height: 82},
        fold: {x: 455.5, y: 0, width: 40, height: 669},
      },
    };

    expect(layoutOf(turned)).toMatchObject({rail: null, header: null});
  });

  describe('open in landscape', () => {
    it('keeps the sidebar next to the screen', () => {
      const layout = layoutOf(duo.openLandscape);

      expect(layout).toMatchObject({
        isWide: true,
        sidebarWidth: SIDEBAR_WIDTH,
        paneWidth: 631,
        rail: {side: 'right', width: 84, top: 124},
        // A centred sheet ends before the status column.
        sheet: {
          margins: {left: 155.5, right: 155.5},
          inset: {left: 0, right: 0},
        },
      });
    });

    it('centres a conversation that is narrower than the screen', () => {
      const layout = layoutOf(duo.openLandscape, {sidebarHidden: true});

      expect(readableMargins(layout, CHAT_MAX_WIDTH)).toEqual({
        left: 97.5,
        right: 173.5,
      });
    });

    it('gives the side of the sidebar to the sidebar', () => {
      const wide = {...duo.openLandscape, insets: insets(0, 84, 34, 20)};

      expect(layoutOf(wide).paneInsets).toEqual({left: 0, right: 76});
      expect(layoutOf(wide, {sidebarHidden: true}).paneInsets).toEqual({
        left: 20,
        right: 76,
      });
    });
  });

  describe('half open', () => {
    it('splits the window on a vertical crease', () => {
      const layout = layoutOf(halfOpenLandscape);

      expect(layout.sidebarWidth).toBe(475.5);
      expect(layout.paneWidth).toBe(475.5);
    });

    it('keeps sheets and dialogs on one page', () => {
      const {sheet, dialog} = layoutOf(halfOpenLandscape);

      expect(sheet.margins).toEqual({left: 8, right: 483.5});
      expect(dialog).toMatchObject({width: 423.5, left: 0, right: 495.5});
    });

    it('lets content scroll over a horizontal crease', () => {
      const flat = layoutOf(duo.openPortrait);

      expect(layoutOf(halfOpenPortrait)).toEqual({
        ...flat,
        crease: {runs: 'across', start: 455.5, end: 495.5},
        dialog: expect.anything(),
      });
    });

    it('puts a dialog on the page that lies flat', () => {
      expect(layoutOf(halfOpenPortrait).dialog).toEqual({
        width: 440,
        left: 0,
        right: 0,
        // The safe area already keeps it 82pt from the top.
        top: 413.5,
        pageHeight: 455.5,
      });
    });
  });
});
