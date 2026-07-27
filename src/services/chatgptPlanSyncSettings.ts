import AsyncStorage from '@react-native-async-storage/async-storage';

const SYNC_CODE_KEY = 'ironbase.chatgptSync.personalCode';
export const getChatGPTSyncCode = async (): Promise<string> => (await AsyncStorage.getItem(SYNC_CODE_KEY))?.trim() ?? '';
export const saveChatGPTSyncCode = async (syncCode: string): Promise<void> => { await AsyncStorage.setItem(SYNC_CODE_KEY, syncCode.trim()); };
export const clearChatGPTSyncCode = async (): Promise<void> => { await AsyncStorage.removeItem(SYNC_CODE_KEY); };
