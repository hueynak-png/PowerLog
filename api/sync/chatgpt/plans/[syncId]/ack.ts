import { createChatGPTPlanHandlers } from '../../../../../server/chatgptPlanSync/handlers';

const handlers = createChatGPTPlanHandlers();

export default { fetch: handlers.acknowledge };
