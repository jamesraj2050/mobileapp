import { Alert, Platform } from 'react-native';

/** Show a simple message. RN `Alert.alert` is unreliable on web. */
export function showUserAlert(title: string, message?: string): void {
  const text = message ? `${title}\n\n${message}` : title;
  if (Platform.OS === 'web') {
    globalThis.alert?.(text);
    return;
  }
  Alert.alert(title, message);
}
