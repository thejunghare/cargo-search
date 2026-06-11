import { Client, Account, Databases, ID, Query } from 'appwrite';
import { Message } from './ai';

// ==========================================
// APPWRITE CONFIGURATION
// ==========================================
// The user needs to fill these in with their actual Appwrite project details!
export const APPWRITE_CONFIG = {
    endpoint: 'https://sgp.cloud.appwrite.io/v1', // Replace if using self-hosted
    projectId: '6a2b0249000da9f62ff8',             // Replace with your Project ID
    databaseId: '6a2b02b6000547c06923',           // Replace with your Database ID
    chatCollectionId: '6a2b02f300052e2bc111'    // Replace with your Collection ID
};

const client = new Client();
client
    .setEndpoint(APPWRITE_CONFIG.endpoint)
    .setProject(APPWRITE_CONFIG.projectId);

export const account = new Account(client);
export const databases = new Databases(client);
export { ID, Query };

// Helper to fetch chat history from Appwrite
export async function fetchChatHistory(userId: string): Promise<Message[]> {
    try {
        const response = await databases.listDocuments(
            APPWRITE_CONFIG.databaseId,
            APPWRITE_CONFIG.chatCollectionId,
            [
                Query.equal('userId', userId),
                Query.orderAsc('$createdAt')
            ]
        );

        return response.documents.map(doc => ({
            role: doc.role,
            text: doc.text
        }));
    } catch (error) {
        console.error("Failed to fetch chat history:", error);
        return [];
    }
}

// Helper to save a single chat message to Appwrite
export async function saveChatMessage(userId: string, message: Message) {
    try {
        await databases.createDocument(
            APPWRITE_CONFIG.databaseId,
            APPWRITE_CONFIG.chatCollectionId,
            ID.unique(),
            {
                userId: userId,
                role: message.role,
                text: message.text
            }
        );
    } catch (error) {
        console.error("Failed to save message to Appwrite:", error);
    }
}
