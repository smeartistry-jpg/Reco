import { StatusBar } from 'expo-status-bar';
import { StyleSheet, Text, View } from 'react-native';
import { JOB_STATES } from '@reco/domain';

// Placeholder screen for the Reco technician app. Real screens arrive with later issues;
// the app never holds business rules, it reads them from the API.
export default function App() {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Reco Technician</Text>
      <Text>Domain core linked: {JOB_STATES.length} job states.</Text>
      <StatusBar style="auto" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  title: {
    fontSize: 22,
    fontWeight: '600',
  },
});
