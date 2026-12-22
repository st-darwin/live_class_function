import { Client, Databases, Query } from 'node-appwrite';
import { AccessToken } from 'livekit-server-sdk';

export default async ({ req, res, error }) => {
  try {
    const jwt = req.headers['x-appwrite-user-jwt'];
    if (!jwt) {
      return res.json({ error: 'Missing user session JWT' }, 401);
    }

    const body =
      typeof req.body === 'string'
        ? JSON.parse(req.body || '{}')
        : req.body || {};

    const { liveClassId, participantName } = body;
    if (!liveClassId) {
      return res.json({ error: 'liveClassId is required' }, 400);
    }

    const endpoint = process.env.APPWRITE_ENDPOINT;
    const projectId = process.env.APPWRITE_PROJECT_ID;

    // Verify caller identity using their session JWT
    const accountRes = await fetch(`${endpoint}/account`, {
      headers: {
        'X-Appwrite-Project': projectId,
        'X-Appwrite-JWT': jwt,
      },
    });

    if (!accountRes.ok) {
      return res.json({ error: 'Invalid session' }, 401);
    }

    const user = await accountRes.json();

    // Server-side DB verification
    const adminClient = new Client()
      .setEndpoint(endpoint)
      .setProject(projectId)
      .setKey(process.env.APPWRITE_API_KEY);

    const databases = new Databases(adminClient);
    const dbId = process.env.APPWRITE_DATABASE_ID;

    const liveClass = await databases.getDocument(
      dbId,
      process.env.APPWRITE_LIVE_CLASSES_COLLECTION_ID || 'live_classes',
      liveClassId
    );

    if (liveClass.status !== 'live') {
      return res.json({ error: 'Class has already ended' }, 403);
    }

    const isLecturer =
      liveClass.lecturerId === user.$id ||
      (Array.isArray(user.labels) && user.labels.includes('lecturer'));

    let canPublish = false;
    let role = 'listener';

    if (isLecturer) {
      canPublish = true;
      role = 'lecturer';
    } else {
      const enrollments = await databases.listDocuments(
        dbId,
        process.env.APPWRITE_ENROLLMENTS_COLLECTION_ID || 'enrollments',
        [
          Query.equal('studentId', user.$id),
          Query.equal('courseId', liveClass.courseId),
          Query.limit(1),
        ]
      );

      if (enrollments.documents.length === 0) {
        return res.json({ error: 'Not enrolled in this course' }, 403);
      }
    }

    const at = new AccessToken(
      process.env.LIVEKIT_API_KEY,
      process.env.LIVEKIT_API_SECRET,
      {
        identity: user.$id,
        name: participantName || user.name || 'Participant',
        metadata: JSON.stringify({ role, courseId: liveClass.courseId }),
        ttl: '2h',
      }
    );

    at.addGrant({
      roomJoin: true,
      room: liveClass.roomName,
      canSubscribe: true,
      canPublish,
      canPublishData: true,
      roomAdmin: isLecturer,
    });

    const token = await at.toJwt();
    return res.json({ token, roomName: liveClass.roomName, role, canPublish });
  } catch (err) {
    error(err?.message || 'Token generation failed');
    return res.json({ error: 'Failed to issue LiveKit token' }, 500);
  }
};
