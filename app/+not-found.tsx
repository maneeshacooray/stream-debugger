import { Link, Stack } from 'expo-router';
import React from 'react';
import { View } from 'react-native';

import { Text } from '@/features/tracks/Text';
import { mono, useTokens } from '@/features/tracks/tokens';

export default function NotFound() {
  const tk = useTokens();
  return (
    <View style={{ flex: 1, backgroundColor: tk.bg, padding: 24, gap: 8, justifyContent: 'center', alignItems: 'center' }}>
      <Stack.Screen options={{ headerShown: false }} />
      <Text style={{ color: tk.text, fontSize: 15 }}>This page doesn’t exist.</Text>
      <Link href="/" style={{ color: tk.text2, fontSize: 13, fontFamily: mono, textDecorationLine: 'underline' }}>
        Back to the player
      </Link>
    </View>
  );
}
