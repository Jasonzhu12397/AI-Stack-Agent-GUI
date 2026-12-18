import { Router, Request, Response } from 'express';
import { Principal } from '../contracts/types';
import { createRequestId, globalChatWorkspace } from '../domain/chatWorkspace';
import { globalPersonalAgentEngine } from '../domain/personalAgent';
import { globalStore } from './store';
import { DataSanitizer } from '../domain/sanitizer';

export const chatRouter = Router();

function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  requestId: string,
  retryable = false,
) {
  return res.status(status).json({
    error: {
      code,
      message,
      request_id: requestId,
      retryable,
    },
  });
}

function getPrincipal(req: Request): Principal {
  return (req as any).principal || globalStore.getCurrentPrincipal();
}

// 1. Execution Targets (Cloud Control Sandbox, EPH-Agent, Target-Agent, Local Computer capability check)
chatRouter.get('/execution-targets', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const items = globalChatWorkspace.getExecutionTargets(principal);
  res.json({ success: true, request_id: requestId, data: items });
});

// 2. Conversations CRUD
chatRouter.get('/conversations', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const project_id = typeof req.query.project_id === 'string' && req.query.project_id ? req.query.project_id : undefined;
  const query = typeof req.query.query === 'string' ? req.query.query : undefined;
  const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
  const include_archived = req.query.archived === 'true';

  const result = globalChatWorkspace.listConversations(principal, {
    project_id,
    query,
    cursor,
    include_archived,
  });

  res.json({
    success: true,
    request_id: requestId,
    items: result.items,
    next_cursor: result.next_cursor,
    total: result.total,
  });
});

chatRouter.post('/conversations', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const { title, mode, project_id, execution_target, personal_agent_id } = req.body || {};

  const conv = globalChatWorkspace.createConversation(principal, {
    title,
    mode,
    project_id,
    execution_target,
    personal_agent_id,
  });

  globalStore.recordAudit({
    trace_id: requestId,
    tenant_id: principal.tenant_id,
    project_id: conv.project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `Conversation/${conv.id}`,
    summary: `Created ${conv.mode} conversation '${conv.title}'`,
    payload_redacted: { conversation_id: conv.id, mode: conv.mode, project_id: conv.project_id },
    status: 'SUCCESS',
  });

  res.status(201).json({
    success: true,
    request_id: requestId,
    conversation_id: conv.id,
    data: conv,
  });
});

chatRouter.get('/conversations/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const data = globalChatWorkspace.getConversation(principal, req.params.id);
  if (!data) {
    return sendError(res, 404, 'CONVERSATION_NOT_FOUND', 'Conversation not found or tenant access denied.', requestId, false);
  }
  res.json({
    success: true,
    request_id: requestId,
    data,
  });
});

chatRouter.patch('/conversations/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const { title, archived, project_id, execution_target } = req.body || {};

  const updated = globalChatWorkspace.updateConversation(principal, req.params.id, {
    title,
    archived,
    project_id,
    execution_target,
  });
  if (!updated) {
    return sendError(res, 404, 'CONVERSATION_NOT_FOUND', 'Conversation not found or tenant access denied.', requestId, false);
  }

  res.json({
    success: true,
    request_id: requestId,
    data: updated,
  });
});

chatRouter.delete('/conversations/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const deleted = globalChatWorkspace.deleteConversation(principal, req.params.id);
  if (!deleted) {
    return sendError(res, 404, 'CONVERSATION_NOT_FOUND', 'Conversation not found or tenant access denied.', requestId, false);
  }

  globalStore.recordAudit({
    trace_id: requestId,
    tenant_id: principal.tenant_id,
    project_id: principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `Conversation/${req.params.id}`,
    summary: `Deleted conversation ${req.params.id}`,
    payload_redacted: { conversation_id: req.params.id },
    status: 'SUCCESS',
  });

  res.json({ success: true, request_id: requestId, deleted_id: req.params.id });
});

// 3. Submit Chat Message & Start Orchestration Run
chatRouter.post('/conversations/:id/messages', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const body = req.body || {};

  const result = globalChatWorkspace.sendMessage(principal, req.params.id, {
    content: body.content,
    attachment_ids: Array.isArray(body.attachments) ? body.attachments : body.attachment_ids,
    knowledge_refs: Array.isArray(body.knowledge_refs) ? body.knowledge_refs : [],
    model_id: body.model || body.model_id,
    execution_mode: body.execution_mode,
    project_id: body.project_id,
    skills: Array.isArray(body.skills) ? body.skills : [],
    tools: Array.isArray(body.tools) ? body.tools : [],
    execution_target: body.execution_target,
    personal_agent_id: body.personal_agent_id,
    confirmed_plan_hash: body.confirmed_plan_hash,
    request_id: requestId,
    tool_args: body.tool_args && typeof body.tool_args === 'object' ? body.tool_args : undefined,
  });

  if (result.error) {
    return sendError(
      res,
      result.error.status,
      result.error.code,
      result.error.message,
      requestId,
      result.error.retryable,
    );
  }

  globalStore.recordAudit({
    trace_id: requestId,
    tenant_id: principal.tenant_id,
    project_id: result.user_message?.project_id || principal.active_project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'RUN_CREATED',
    target_resource: `Run/${result.run?.run_id}`,
    summary: `Submitted chat workspace turn in ${req.params.id} (target=${result.user_message?.execution_target})`,
    payload_redacted: DataSanitizer.sanitizeObject({
      conversation_id: req.params.id,
      skills: body.skills || [],
      tools: body.tools || [],
      execution_target: result.user_message?.execution_target,
    }),
    status: 'SUCCESS',
  });

  res.status(201).json({
    success: true,
    request_id: requestId,
    message_id: result.assistant_message?.id,
    run_id: result.run?.run_id,
    data: {
      user_message: result.user_message,
      assistant_message: result.assistant_message,
      run: result.run,
    },
  });
});

// Feedback on assistant message
chatRouter.patch('/conversations/:id/messages/:messageId/feedback', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const convData = globalChatWorkspace.getConversation(principal, req.params.id);
  if (!convData) {
    return sendError(res, 404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.', requestId);
  }
  const msg = convData.messages.find((m) => m.id === req.params.messageId);
  if (!msg) {
    return sendError(res, 404, 'MESSAGE_NOT_FOUND', 'Message not found.', requestId);
  }
  const fb = req.body?.feedback;
  msg.feedback = fb === 'up' || fb === 'down' ? fb : null;
  res.json({ success: true, request_id: requestId, data: msg });
});

// 4. SSE Event Stream for Chat Run (supports Last-Event-ID / cursor resume)
chatRouter.get('/runs/:id/events', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const runId = req.params.id;
  const run = globalChatWorkspace.getRun(principal, runId);
  if (!run) {
    return sendError(res, 404, 'RUN_NOT_FOUND', `Streaming run '${runId}' not found.`, requestId);
  }

  const lastEventHeader = req.header('Last-Event-ID');
  const cursorParam = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
  const afterSequence = parseInt(lastEventHeader || cursorParam || '0', 10) || 0;

  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  const writeSSE = (evt: any) => {
    if (closed) return;
    res.write(`id: ${evt.sequence}\n`);
    res.write(`event: ${evt.event}\n`);
    res.write(`data: ${JSON.stringify(evt)}\n\n`);
    if (evt.event === 'message.completed' || evt.event === 'message.failed' || evt.event === 'run.cancelled') {
      // Allow client to receive terminal event cleanly and close stream
      setTimeout(() => {
        if (!closed) {
          closed = true;
          unsub?.();
          res.end();
        }
      }, 20);
    }
  };

  const unsub = globalChatWorkspace.subscribeRunEvents(principal, runId, afterSequence, writeSSE);
  const keepalive = setInterval(() => {
    if (!closed) {
      res.write(`: heartbeat ${Date.now()}\n\n`);
    }
  }, 10000);

  req.on('close', () => {
    closed = true;
    clearInterval(keepalive);
    unsub?.();
  });
});

// 5. File Upload & Authenticated Retrieval / Download
chatRouter.post('/files', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const { name, mime_type, content_base64, project_id } = req.body || {};

  if (!name || !content_base64) {
    return sendError(res, 400, 'INVALID_UPLOAD_PAYLOAD', 'File name and content_base64 are required.', requestId);
  }

  const uploaded = globalChatWorkspace.uploadFile(principal, {
    name,
    mime_type,
    content_base64,
    project_id,
  });

  if (uploaded.error || !uploaded.file) {
    return sendError(
      res,
      uploaded.error?.status || 400,
      uploaded.error?.code || 'UPLOAD_FAILED',
      uploaded.error?.message || 'File upload failed.',
      requestId,
    );
  }

  const { content_base64: _hidden, ...meta } = uploaded.file;
  res.status(201).json({
    success: true,
    request_id: requestId,
    file_id: meta.file_id,
    data: meta,
  });
});

chatRouter.get('/files/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const file = globalChatWorkspace.getAuthorizedFile(principal, req.params.id);
  if (!file) {
    return sendError(res, 404, 'FILE_NOT_FOUND', 'File not found or access denied.', requestId);
  }
  const { content_base64: _hidden, ...meta } = file;
  res.json({ success: true, request_id: requestId, data: meta });
});

chatRouter.get('/files/:id/download', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const file = globalChatWorkspace.getAuthorizedFile(principal, req.params.id);
  if (!file) {
    return sendError(res, 404, 'FILE_NOT_FOUND', 'File not found or access denied.', requestId);
  }

  const buffer = Buffer.from(file.content_base64, 'base64');
  res.setHeader('Content-Type', file.mime_type);
  res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buffer);
});

// 6. Knowledge Collections & Index Sync
chatRouter.get('/knowledge/collections', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const projectId = typeof req.query.project_id === 'string' && req.query.project_id ? req.query.project_id : undefined;
  const items = globalChatWorkspace.listKnowledgeCollections(principal, projectId);
  res.json({ success: true, request_id: requestId, data: items });
});

chatRouter.post('/knowledge/collections', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  try {
    const col = globalChatWorkspace.createKnowledgeCollection(principal, {
      name: req.body?.name,
      description: req.body?.description,
      acl_roles: Array.isArray(req.body?.acl_roles) ? req.body.acl_roles : undefined,
      project_id: req.body?.project_id,
    });
    globalStore.recordAudit({
      trace_id: requestId,
      tenant_id: principal.tenant_id,
      project_id: col.project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `KnowledgeCollection/${col.id}`,
      summary: `Created ACL-isolated knowledge collection '${col.name}'`,
      payload_redacted: { collection_id: col.id, acl_roles: col.acl_roles },
      status: 'SUCCESS',
    });
    res.status(201).json({ success: true, request_id: requestId, data: col });
  } catch (err: any) {
    return sendError(res, 400, 'COLLECTION_CREATE_ERROR', err?.message || 'Failed to create collection.', requestId);
  }
});

chatRouter.delete('/knowledge/collections/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  try {
    const ok = globalChatWorkspace.deleteKnowledgeCollection(principal, req.params.id);
    if (!ok) {
      return sendError(res, 404, 'COLLECTION_NOT_FOUND', 'Knowledge collection not found or access denied.', requestId);
    }
    res.json({ success: true, request_id: requestId, data: { deleted: true, id: req.params.id } });
  } catch (err: any) {
    return sendError(res, 400, 'COLLECTION_PROTECTED', err?.message || 'Protected baseline collection.', requestId);
  }
});

chatRouter.post('/knowledge/collections/:id/sync', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const updated = globalChatWorkspace.syncKnowledgeCollection(principal, req.params.id);
  if (!updated) {
    return sendError(res, 404, 'COLLECTION_NOT_FOUND', 'Knowledge collection not found or access denied.', requestId);
  }
  res.json({ success: true, request_id: requestId, data: updated });
});

chatRouter.post('/knowledge/documents', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  try {
    const result = globalChatWorkspace.authorKnowledgeDocument(principal, {
      collection_id: req.body?.collection_id,
      title: req.body?.title,
      content: req.body?.content,
      tags: Array.isArray(req.body?.tags)
        ? req.body.tags
        : typeof req.body?.tags === 'string'
          ? req.body.tags.split(',').map((s: string) => s.trim()).filter(Boolean)
          : undefined,
      source_uri: req.body?.source_uri,
    });

    globalStore.recordAudit({
      trace_id: requestId,
      tenant_id: principal.tenant_id,
      project_id: result.collection.project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `KnowledgeDocument/${result.document.id}`,
      summary: `Authored & indexed knowledge document '${result.document.title}' in ${result.collection.id}`,
      payload_redacted: {
        collection_id: result.collection.id,
        document_id: result.document.id,
        source_uri: result.document.source_uri,
      },
      status: 'SUCCESS',
    });

    res.status(201).json({ success: true, request_id: requestId, data: result });
  } catch (err: any) {
    return sendError(res, 400, 'AUTHOR_DOCUMENT_ERROR', err?.message || 'Failed to author knowledge document.', requestId);
  }
});

chatRouter.get('/knowledge/documents/:collectionId/:docId', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const found = globalChatWorkspace.getKnowledgeDocumentContent(
    principal,
    req.params.collectionId,
    req.params.docId,
  );
  if (!found) {
    return sendError(res, 404, 'DOCUMENT_NOT_FOUND', 'Knowledge document not found or access denied.', requestId);
  }
  res.json({ success: true, request_id: requestId, data: found });
});

chatRouter.patch('/knowledge/documents/:collectionId/:docId', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  try {
    const tags = Array.isArray(req.body?.tags)
      ? req.body.tags
      : typeof req.body?.tags === 'string'
        ? req.body.tags.split(',').map((s: string) => s.trim()).filter(Boolean)
        : undefined;
    const updated = globalChatWorkspace.updateKnowledgeDocument(
      principal,
      req.params.collectionId,
      req.params.docId,
      {
        title: req.body?.title,
        content: req.body?.content,
        tags,
      },
    );
    if (!updated) {
      return sendError(res, 404, 'DOCUMENT_NOT_FOUND', 'Knowledge document not found or access denied.', requestId);
    }

    globalStore.recordAudit({
      trace_id: requestId,
      tenant_id: principal.tenant_id,
      project_id: updated.collection.project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `KnowledgeDocument/${updated.document.id}`,
      summary: `Updated knowledge document '${updated.document.title}' in ${updated.collection.id}`,
      payload_redacted: {
        collection_id: updated.collection.id,
        document_id: updated.document.id,
      },
      status: 'SUCCESS',
    });

    res.json({ success: true, request_id: requestId, data: updated });
  } catch (err: any) {
    return sendError(res, 400, 'UPDATE_DOCUMENT_ERROR', err?.message || 'Failed to update knowledge document.', requestId);
  }
});

chatRouter.delete('/knowledge/documents/:collectionId/:docId', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  try {
    const deleted = globalChatWorkspace.deleteKnowledgeDocument(principal, req.params.collectionId, req.params.docId);
    if (!deleted) {
      return sendError(res, 404, 'DOCUMENT_NOT_FOUND', 'Authored document not found or access denied.', requestId);
    }
    res.json({ success: true, request_id: requestId, data: { deleted: true } });
  } catch (err: any) {
    return sendError(res, 400, 'DELETE_DOCUMENT_ERROR', err?.message || 'Failed to delete document.', requestId);
  }
});

// 7. Scheduled Tasks (Schedule API)
chatRouter.get('/schedules', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const projectId = typeof req.query.project_id === 'string' && req.query.project_id ? req.query.project_id : undefined;
  const items = globalChatWorkspace.listSchedules(principal, projectId);
  res.json({ success: true, request_id: requestId, data: items });
});

chatRouter.post('/schedules', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const { name, prompt, cron, timezone, project_id, execution_target } = req.body || {};

  if (!name?.trim() || !prompt?.trim()) {
    return sendError(res, 400, 'INVALID_SCHEDULE', 'Schedule name and prompt are required.', requestId);
  }

  const created = globalChatWorkspace.createSchedule(principal, {
    name,
    prompt,
    cron,
    timezone,
    project_id,
    execution_target,
  });

  globalStore.recordAudit({
    trace_id: requestId,
    tenant_id: principal.tenant_id,
    project_id: created.project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'CONFIG_UPDATED',
    target_resource: `Schedule/${created.id}`,
    summary: `Created scheduled task '${created.name}' (${created.cron} ${created.timezone})`,
    payload_redacted: { schedule_id: created.id, cron: created.cron, timezone: created.timezone },
    status: 'SUCCESS',
  });

  res.status(201).json({ success: true, request_id: requestId, data: created });
});

chatRouter.patch('/schedules/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  try {
    const updated = globalChatWorkspace.updateSchedule(principal, req.params.id, {
      name: req.body?.name,
      prompt: req.body?.prompt,
      cron: req.body?.cron,
      timezone: req.body?.timezone,
      execution_target: req.body?.execution_target,
    });
    if (!updated) {
      return sendError(res, 404, 'SCHEDULE_NOT_FOUND', 'Scheduled task not found.', requestId);
    }
    globalStore.recordAudit({
      trace_id: requestId,
      tenant_id: principal.tenant_id,
      project_id: updated.project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `Schedule/${updated.id}`,
      summary: `Updated scheduled task '${updated.name}' (${updated.cron} ${updated.timezone})`,
      payload_redacted: { schedule_id: updated.id, cron: updated.cron, timezone: updated.timezone },
      status: 'SUCCESS',
    });
    res.json({ success: true, request_id: requestId, data: updated });
  } catch (err: any) {
    return sendError(res, 400, 'INVALID_SCHEDULE_UPDATE', err?.message || 'Failed to update schedule.', requestId);
  }
});

chatRouter.post('/schedules/:id/pause', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const updated = globalChatWorkspace.setScheduleStatus(principal, req.params.id, 'PAUSED');
  if (!updated) {
    return sendError(res, 404, 'SCHEDULE_NOT_FOUND', 'Scheduled task not found.', requestId);
  }
  res.json({ success: true, request_id: requestId, data: updated });
});

chatRouter.post('/schedules/:id/resume', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const updated = globalChatWorkspace.setScheduleStatus(principal, req.params.id, 'ACTIVE');
  if (!updated) {
    return sendError(res, 404, 'SCHEDULE_NOT_FOUND', 'Scheduled task not found.', requestId);
  }
  res.json({ success: true, request_id: requestId, data: updated });
});

chatRouter.post('/schedules/:id/run', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const result = globalChatWorkspace.runScheduleNow(principal, req.params.id);
  if (result.error) {
    return sendError(res, result.error.status, result.error.code, result.error.message, requestId);
  }

  globalStore.recordAudit({
    trace_id: requestId,
    tenant_id: principal.tenant_id,
    project_id: result.schedule!.project_id,
    actor_id: principal.actor_id,
    actor_name: principal.actor_name,
    actor_role: principal.role,
    event_type: 'RUN_CREATED',
    target_resource: `Schedule/${result.schedule!.id}`,
    summary: `Triggered scheduled task '${result.schedule!.name}' immediately -> conversation ${result.conversation!.id}`,
    payload_redacted: {
      schedule_id: result.schedule!.id,
      conversation_id: result.conversation!.id,
      run_id: result.run?.run_id,
      execution_target: result.schedule!.execution_target,
    },
    status: 'SUCCESS',
  });

  res.json({
    success: true,
    request_id: requestId,
    data: {
      schedule: result.schedule,
      conversation: result.conversation,
      run: result.run,
    },
  });
});

chatRouter.delete('/schedules/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const ok = globalChatWorkspace.deleteSchedule(principal, req.params.id);
  if (!ok) {
    return sendError(res, 404, 'SCHEDULE_NOT_FOUND', 'Scheduled task not found.', requestId);
  }
  res.json({ success: true, request_id: requestId, deleted_id: req.params.id });
});

// 8. Personal Agent Hub & Long-Term Memory
chatRouter.get('/personal-agent', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const state = globalPersonalAgentEngine.getState(principal);
  res.json({ success: true, request_id: requestId, data: state });
});

chatRouter.post('/personal-agent/profiles', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  try {
    const profile = globalPersonalAgentEngine.createProfile(principal, req.body || {});
    globalStore.recordAudit({
      trace_id: requestId,
      tenant_id: principal.tenant_id,
      project_id: profile.preferred_project_id,
      actor_id: principal.actor_id,
      actor_name: principal.actor_name,
      actor_role: principal.role,
      event_type: 'CONFIG_UPDATED',
      target_resource: `PersonalAgent/${profile.id}`,
      summary: `Created Personal Agent '${profile.name}' (autonomy=${profile.autonomy_level})`,
      payload_redacted: { id: profile.id, name: profile.name, target: profile.default_target_id },
      status: 'SUCCESS',
    });
    res.status(201).json({ success: true, request_id: requestId, data: profile });
  } catch (err: any) {
    return sendError(res, 400, 'PERSONAL_AGENT_CREATE_ERROR', err?.message || 'Failed to create Personal Agent.', requestId);
  }
});

chatRouter.put('/personal-agent/profiles/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const updated = globalPersonalAgentEngine.updateProfile(principal, req.params.id, req.body || {});
  if (!updated) {
    return sendError(res, 404, 'PERSONAL_AGENT_NOT_FOUND', 'Personal Agent profile not found.', requestId);
  }
  res.json({ success: true, request_id: requestId, data: updated });
});

chatRouter.post('/personal-agent/profiles/:id/activate', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const activated = globalPersonalAgentEngine.activateProfile(principal, req.params.id);
  if (!activated) {
    return sendError(res, 404, 'PERSONAL_AGENT_NOT_FOUND', 'Personal Agent profile not found.', requestId);
  }
  res.json({ success: true, request_id: requestId, data: activated });
});

chatRouter.delete('/personal-agent/profiles/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const resDel = globalPersonalAgentEngine.deleteProfile(principal, req.params.id);
  if (!resDel.deleted) {
    const isNotFound = resDel.error?.includes('not found');
    return sendError(
      res,
      isNotFound ? 404 : 400,
      isNotFound ? 'PERSONAL_AGENT_NOT_FOUND' : 'PERSONAL_AGENT_PROTECTED',
      resDel.error || 'Unable to delete Personal Agent.',
      requestId,
    );
  }
  res.json({ success: true, request_id: requestId, data: { deleted: true, id: req.params.id } });
});

chatRouter.post('/personal-agent/memories', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  try {
    const item = globalPersonalAgentEngine.addMemory(principal, req.body || {});
    res.status(201).json({ success: true, request_id: requestId, data: item });
  } catch (err: any) {
    return sendError(res, 400, 'PERSONAL_MEMORY_ERROR', err?.message || 'Failed to save memory.', requestId);
  }
});

chatRouter.patch('/personal-agent/memories/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const updated = globalPersonalAgentEngine.updateMemory(principal, req.params.id, req.body || {});
  if (!updated) {
    return sendError(res, 404, 'PERSONAL_MEMORY_NOT_FOUND', 'Personal memory item not found.', requestId);
  }
  res.json({ success: true, request_id: requestId, data: updated });
});

chatRouter.delete('/personal-agent/memories/:id', (req: Request, res: Response) => {
  const requestId = createRequestId();
  const principal = getPrincipal(req);
  const deleted = globalPersonalAgentEngine.deleteMemory(principal, req.params.id);
  if (!deleted) {
    return sendError(res, 404, 'PERSONAL_MEMORY_NOT_FOUND', 'Personal memory item not found.', requestId);
  }
  res.json({ success: true, request_id: requestId, data: { deleted: true, id: req.params.id } });
});
