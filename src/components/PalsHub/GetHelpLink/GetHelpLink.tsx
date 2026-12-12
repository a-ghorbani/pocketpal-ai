import React, {useContext} from 'react';
import {Alert, Linking, Platform} from 'react-native';

import DeviceInfo from 'react-native-device-info';
import {Button} from 'react-native-paper';

import {SUPPORT_EMAIL} from '../../../config/urls';
import {t} from '../../../locales';
import {L10nContext} from '../../../utils';

interface GetHelpLinkProps {
  supportCodes: string[];
  testID: string;
}

export const GetHelpLink: React.FC<GetHelpLinkProps> = ({
  supportCodes,
  testID,
}) => {
  const copy = useContext(L10nContext).palsScreen.purchase;

  const handlePress = async () => {
    const body = [
      '',
      '',
      ...supportCodes.map(code => t(copy.supportCode, {code})),
      t(copy.helpEmailVersion, {
        version: `${DeviceInfo.getVersion()} (${DeviceInfo.getBuildNumber()})`,
      }),
      t(copy.helpEmailPlatform, {
        platform: Platform.OS === 'ios' ? 'iOS' : 'Android',
      }),
    ].join('\n');
    const url = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(
      copy.helpEmailSubject,
    )}&body=${encodeURIComponent(body)}`;
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert(copy.getHelp, t(copy.noEmailApp, {email: SUPPORT_EMAIL}));
    }
  };

  return (
    <Button testID={testID} mode="text" compact onPress={handlePress}>
      {copy.getHelp}
    </Button>
  );
};
