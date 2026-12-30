import {StyleSheet} from 'react-native';
import {Theme} from '../../utils/types';
import {CONTENT_MAX_WIDTH} from '../../utils/adaptiveLayout';

export const createStyles = ({
  theme,
  width,
  bottomInset,
}: {
  theme: Theme;
  width: number;
  bottomInset: number;
}) =>
  StyleSheet.create({
    container: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: '#000',
      overflow: 'hidden',
      zIndex: 1,
    },
    camera: {
      flex: 1,
    },
    // Stacked up from the bottom, so the rows can't meet in a short window
    controls: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: bottomInset + 8,
      alignItems: 'center',
      gap: 12,
    },
    controlsContainer: {
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 20, // Space between close and flip buttons
    },
    closeButton: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: 'rgba(0, 0, 0, 0.5)',
      borderWidth: 1,
      borderColor: 'rgba(255, 255, 255, 0.2)',
      justifyContent: 'center',
      alignItems: 'center',
    },
    closeButtonIcon: {
      color: '#fff',
      fontSize: 20,
    },
    flipButton: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: 'rgba(0, 0, 0, 0.5)',
      borderWidth: 1,
      borderColor: 'rgba(255, 255, 255, 0.2)',
      justifyContent: 'center',
      alignItems: 'center',
    },
    flipButtonIcon: {
      color: '#fff',
      fontSize: 20,
    },
    permissionContainer: {
      height: 250,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.colors.background,
      borderRadius: 12,
      marginHorizontal: 16,
      marginVertical: 8,
      zIndex: 1,
    },
    permissionText: {
      color: theme.colors.onBackground,
      fontSize: 16,
      marginBottom: 20,
      textAlign: 'center',
      paddingHorizontal: 20,
    },
    intervalControlsContainer: {
      width: '50%', // Take up 50% of screen width
      maxWidth: 240,
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 8,
      backgroundColor: 'rgba(0, 0, 0, 0.5)',
      borderRadius: 25, // Make it oval-shaped
      borderWidth: 1,
      borderColor: 'rgba(255, 255, 255, 0.2)',
    },
    intervalLabel: {
      color: '#fff',
      fontSize: 11,
      marginRight: 4,
      fontWeight: '500',
      textShadowColor: 'rgba(0, 0, 0, 0.5)',
      textShadowOffset: {width: 0, height: 1},
      textShadowRadius: 1,
    },
    intervalValue: {
      color: '#fff',
      fontSize: 12,
      marginHorizontal: 8,
      minWidth: 40,
      textAlign: 'center',
      fontWeight: '600',
      textShadowColor: 'rgba(0, 0, 0, 0.5)',
      textShadowOffset: {width: 0, height: 1},
      textShadowRadius: 1,
    },
    intervalButton: {
      width: 26,
      height: 26,
      borderRadius: 13,
      backgroundColor: 'rgba(0, 0, 0, 0.5)',
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: 'rgba(255, 255, 255, 0.2)',
    },
    intervalButtonText: {
      color: '#fff',
      fontSize: 14,
      fontWeight: 'bold',
    },
    responseOverlayContainer: {
      position: 'absolute',
      bottom: 180,
      left: Math.max(16, (width - CONTENT_MAX_WIDTH) / 2),
      right: Math.max(16, (width - CONTENT_MAX_WIDTH) / 2),
      maxHeight: '40%',
    },
    responseText: {
      color: '#fff',
      fontSize: 16,
      lineHeight: 22,
      fontWeight: '400',
    },
  });
