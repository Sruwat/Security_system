import React from 'react';
import {Alert, StyleSheet, Text, View} from 'react-native';
import {useNavigation, useRoute} from '@react-navigation/native';
import type {NativeStackNavigationProp, NativeStackScreenProps} from '@react-navigation/native-stack';
import {FigmaActionButton, FigmaInnerLayout, figmaPalette} from '../../components/FigmaKit';
import type {RootStackParamList} from '../../navigation/routes';
import {protectionManager} from '../../services/protection/ProtectionManager';

type RemoveAppProps = NativeStackScreenProps<RootStackParamList, 'RemoveApp'>;

export function RemoveAppScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RemoveAppProps['route']>();
  const palette = figmaPalette.light;
  const {app} = route.params;
  const [removing, setRemoving] = React.useState(false);

  const confirmRemove = React.useCallback(async () => {
    setRemoving(true);
    try {
      await protectionManager.removeProtection(app.packageName);
      navigation.replace('AppRemoved', {label: app.label});
    } catch (error) {
      Alert.alert('Remove failed', error instanceof Error ? error.message : 'Unable to remove protection.');
      setRemoving(false);
    }
  }, [app.label, app.packageName, navigation]);

  return (
    <FigmaInnerLayout variant="light" title="Remove Protection" onBackPress={() => navigation.goBack()}>
      <View style={styles.fill}>
        <Text style={[styles.subtitle, {color: palette.textSecondary}]}>Remove {app.label} from your protected apps list?</Text>

        <View style={[styles.card, {backgroundColor: palette.surface, borderColor: palette.border}]}>
          <Text style={[styles.cardTitle, {color: palette.textPrimary}]}>Remove Protection</Text>
          <Text style={[styles.cardBody, {color: palette.textSecondary}]}>
            Hide and lock rules for {app.label} will be cleared from this device.
          </Text>
        </View>

        <View style={styles.actions}>
          <FigmaActionButton variant="light" label={removing ? 'Removing...' : 'Remove Protection'} onPress={() => void confirmRemove()} />
          <FigmaActionButton variant="light" label="Cancel" tone="secondary" onPress={() => navigation.goBack()} />
        </View>

        <Text style={styles.warning}>This action removes the stored protection for this app.</Text>
      </View>
    </FigmaInnerLayout>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  subtitle: {
    marginTop: 6,
    fontSize: 13,
    lineHeight: 18,
  },
  card: {
    marginTop: 28,
    borderWidth: 1,
    borderRadius: 34,
    paddingHorizontal: 24,
    paddingVertical: 28,
    gap: 20,
  },
  cardTitle: {
    fontSize: 28,
    fontWeight: '800',
    lineHeight: 34,
  },
  cardBody: {
    fontSize: 14,
    lineHeight: 24,
  },
  actions: {
    marginTop: 24,
    gap: 18,
  },
  warning: {
    marginTop: 28,
    textAlign: 'center',
    color: '#FFB4A7',
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
});
