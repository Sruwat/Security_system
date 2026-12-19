import React from 'react';
import {Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {useNavigation} from '@react-navigation/native';
import type {NativeStackNavigationProp} from '@react-navigation/native-stack';
import {FigmaBottomNav, FigmaRootLayout, figmaPalette} from '../../components/FigmaKit';
import {useAppVariant} from '../../hooks/useAppVariant';
import type {RootStackParamList} from '../../navigation/routes';
import {usePrimaryDrawer} from '../../navigation/usePrimaryDrawer';
import {nativeBridge} from '../../native';
import {describeProtection, lockTypeLabel} from '../../services/protection/protectionState';
import {localDataRepository} from '../../storage/LocalDataRepository';
import type {AppProtection, AppSettings, PermissionStatus} from '../../types/domain';

function GroupCard(props: {
  title: string;
  rows: Array<{title: string; subtitle: string; onPress: () => void}>;
  palette: (typeof figmaPalette)[keyof typeof figmaPalette];
}) {
  return (
    <View style={[styles.groupCard, {backgroundColor: props.palette.surface, borderColor: props.palette.border}]}>
      <Text style={[styles.groupTitle, {color: props.palette.textPrimary}]}>{props.title}</Text>
      <View style={styles.groupRows}>
        {props.rows.map(row => (
          <Pressable key={row.title} onPress={row.onPress} style={styles.row}>
            <View style={styles.rowBody}>
              <Text style={[styles.rowTitle, {color: props.palette.textPrimary}]}>{row.title}</Text>
              <Text style={[styles.rowSubtitle, {color: props.palette.textSecondary}]}>{row.subtitle}</Text>
            </View>
            <Text style={[styles.rowChevron, {color: props.palette.textSecondary}]}>{'>'}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function SettingsScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const variant = useAppVariant();
  const palette = figmaPalette[variant];
  const {drawerOpen, openDrawer, closeDrawer, drawerDestinations} = usePrimaryDrawer();
  const [settings, setSettings] = React.useState<AppSettings | null>(null);
  const [protectedApps, setProtectedApps] = React.useState<AppProtection[]>([]);
  const [permissionStatuses, setPermissionStatuses] = React.useState<PermissionStatus[]>([]);

  React.useEffect(() => {
    void localDataRepository.getSettings().then(setSettings);
    void localDataRepository.getProtectedApps().then(setProtectedApps);
    void nativeBridge.getPermissionStatuses().then(setPermissionStatuses);
    const unsubscribeSettings = localDataRepository.subscribeToSettings(setSettings);
    const unsubscribeApps = localDataRepository.subscribeToProtectedApps(setProtectedApps);

    return () => {
      unsubscribeSettings();
      unsubscribeApps();
    };
  }, []);

  if (!settings) {
    return (
      <FigmaRootLayout
        variant={variant}
        title="Settings"
        drawerTitle="VaultX"
        drawerOpen={drawerOpen}
        onDrawerOpen={openDrawer}
        onDrawerClose={closeDrawer}
        drawerDestinations={drawerDestinations}>
        <View style={styles.loadingShell}>
          <Text style={[styles.loadingText, {color: palette.textSecondary}]}>Loading settings...</Text>
        </View>
      </FigmaRootLayout>
    );
  }

  const hiddenApps = protectedApps.filter(app => app.isHidden);
  const lockedApps = protectedApps.filter(app => app.isLocked);
  const hideAndLockApps = protectedApps.filter(app => app.isHidden && app.isLocked);
  const sampleProtectedApp = protectedApps[0];
  const launcherStatus = permissionStatuses.find(item => item.key === 'defaultLauncher');
  const backgroundStatus = permissionStatuses.find(item => item.key === 'backgroundProtection');

  return (
    <FigmaRootLayout
      variant={variant}
      title="Settings"
      drawerTitle="VaultX"
      drawerOpen={drawerOpen}
      onDrawerOpen={openDrawer}
      onDrawerClose={closeDrawer}
      drawerDestinations={drawerDestinations}
      headerStyle="prototype"
      headerDotColor="#818CF8"
      bottomNav={
        <FigmaBottomNav
          variant={variant}
          active="settings"
          onLauncherPress={() => navigation.navigate('FeatureHub')}
          onDashboardPress={() => navigation.navigate('Vault')}
          onAccessPress={() => navigation.navigate('Gallery')}
          onSettingsPress={() => navigation.navigate('Settings')}
        />
      }>
      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <Text style={[styles.subtitle, {color: palette.textSecondary}]}>Keep your VaultX protection simple and personal.</Text>

        <GroupCard
          title="Lock Options"
          palette={palette}
          rows={[
            {
              title: 'Primary Lock',
              subtitle: `Current default: ${lockTypeLabel(settings.defaultLockType)}`,
              onPress: () => navigation.navigate('PrimaryLock', {flow: 'APP_LOCK'}),
            },
            {
              title: 'Auto-lock',
              subtitle: backgroundStatus ? backgroundStatus.status.replace(/_/g, ' ') : `Current timeout: ${settings.autoLockSecondsDefault}s`,
              onPress: () => navigation.navigate('AutoLockSettings'),
            },
          ]}
        />

        <GroupCard
          title="Stealth & Decoy"
          palette={palette}
          rows={[
            {
              title: 'Smart Hide Trigger',
              subtitle: settings.secretAccessType.replace(/_/g, ' '),
              onPress: () => navigation.navigate('SecretEntry', {flow: 'SMART_HIDE'}),
            },
            {
              title: 'Hidden Apps in Vault',
              subtitle: `${hiddenApps.length} app${hiddenApps.length === 1 ? '' : 's'} in Vault`,
              onPress: () => navigation.navigate('Vault'),
            },
          ]}
        />

        <GroupCard
          title="Appearance & Themes"
          palette={palette}
          rows={[
            {
              title: 'App Disguise',
              subtitle: settings.disguiseType,
              onPress: () => navigation.navigate('SecretEntry', {flow: 'SMART_HIDE'}),
            },
            {
              title: 'Appearance',
              subtitle: settings.theme.toLowerCase(),
              onPress: () => navigation.navigate('AppearanceSettings'),
            },
          ]}
        />

        <GroupCard
          title="App Security"
          palette={palette}
          rows={[
            {
              title: 'Manage Protected Apps',
              subtitle: sampleProtectedApp ? `${sampleProtectedApp.label}: ${describeProtection(sampleProtectedApp)}` : 'Hide ON/OFF, Lock ON/OFF, Change Lock, Remove Protection',
              onPress: () => navigation.navigate('ManageApps'),
            },
            {
              title: 'Locked Apps',
              subtitle: `${lockedApps.length} app${lockedApps.length === 1 ? '' : 's'}`,
              onPress: () => navigation.navigate('AddApps', {preset: 'LOCK', flow: 'APP_LOCK'}),
            },
            {
              title: 'Hide + Lock',
              subtitle: `${hideAndLockApps.length} app${hideAndLockApps.length === 1 ? '' : 's'}`,
              onPress: () => navigation.navigate('AddApps', {preset: 'LOCK_HIDE', flow: 'LOCK_HIDE'}),
            },
          ]}
        />

        <GroupCard
          title="Recovery"
          palette={palette}
          rows={[
            {
              title: 'Privacy Center',
              subtitle: launcherStatus ? `Launcher: ${launcherStatus.status.replace(/_/g, ' ')}` : 'Check launcher and accessibility readiness',
              onPress: () => navigation.navigate('PrivacyCenter'),
            },
            {
              title: 'AdManager Rules',
              subtitle: 'Review local ad surfaces and placement rules',
              onPress: () => navigation.navigate('AdManagerRules'),
            },
          ]}
        />
      </ScrollView>
    </FigmaRootLayout>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    paddingBottom: 18,
  },
  loadingShell: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: {
    fontSize: 14,
    lineHeight: 18,
  },
  subtitle: {
    marginTop: 6,
    fontSize: 14,
    lineHeight: 19,
  },
  groupCard: {
    marginTop: 18,
    borderRadius: 28,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 18,
  },
  groupTitle: {
    fontSize: 16,
    fontWeight: '800',
    lineHeight: 20,
  },
  groupRows: {
    marginTop: 10,
    gap: 10,
  },
  row: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowBody: {
    flex: 1,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 18,
  },
  rowSubtitle: {
    marginTop: 4,
    fontSize: 11,
    lineHeight: 15,
  },
  rowChevron: {
    fontSize: 20,
    lineHeight: 24,
    fontWeight: '700',
  },
});
