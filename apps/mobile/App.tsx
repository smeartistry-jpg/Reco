import { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { Button, StyleSheet, Text, TextInput, View } from 'react-native';
import { refresh, requestCode, signOut, verifyCode } from './src/session.ts';

// Technician app: sign in with a code sent by SMS. The app holds no business rules; the API
// decides whether a code is valid. Real screens arrive with later issues.
export default function App() {
  const [state, setState] = useState<'loading' | 'phone' | 'code' | 'signedIn'>('loading');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    refresh().then((ok) => setState(ok ? 'signedIn' : 'phone'), () => setState('phone'));
  }, []);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch {
      setMessage('Could not reach Reco. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  const send = () =>
    run(async () => {
      const res = await requestCode(phone);
      setMessage(res.ok ? 'If this number is registered, an SMS code is on its way. It expires in 10 minutes.' : (res.detail ?? 'Check the phone number.'));
      if (res.ok) setState('code');
    });

  const verify = () =>
    run(async () => {
      const res = await verifyCode(phone, code);
      setMessage(res.ok ? null : (res.detail ?? 'That code did not work.'));
      if (res.ok) setState('signedIn');
    });

  const out = () =>
    run(async () => {
      await signOut();
      setCode('');
      setState('phone');
    });

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Reco Technician</Text>
      {state === 'loading' && <Text>Loading…</Text>}
      {state === 'phone' && (
        <>
          <TextInput style={styles.input} placeholder="Phone number, e.g. 0803 123 4567" keyboardType="phone-pad" autoComplete="tel" value={phone} onChangeText={setPhone} />
          <Button title={busy ? 'Sending…' : 'Send code'} disabled={busy || !phone} onPress={send} />
        </>
      )}
      {state === 'code' && (
        <>
          <TextInput style={styles.input} placeholder="6-digit code" keyboardType="number-pad" autoComplete="sms-otp" textContentType="oneTimeCode" maxLength={6} value={code} onChangeText={setCode} />
          <Button title={busy ? 'Checking…' : 'Sign in'} disabled={busy || code.length !== 6} onPress={verify} />
          <Button title="Use a different number" onPress={() => { setState('phone'); setCode(''); setMessage(null); }} />
        </>
      )}
      {state === 'signedIn' && (
        <>
          <Text>You are signed in.</Text>
          <Button title={busy ? 'Signing out…' : 'Sign out'} disabled={busy} onPress={out} />
        </>
      )}
      {message && <Text style={styles.message}>{message}</Text>}
      <StatusBar style="auto" />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  title: { fontSize: 22, fontWeight: '600' },
  input: { alignSelf: 'stretch', borderWidth: 1, borderColor: '#ccc', borderRadius: 8, padding: 12, fontSize: 16 },
  message: { textAlign: 'center', color: '#444' },
});
