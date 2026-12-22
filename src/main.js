
import { Client, Account, Databases, Query } from 'node-appwrite';
import { AccessToken } from 'livekit-server-sdk';

export default async ({ req, res, log, error }) => {
  try {
    const endpoint = (
      process.env.APPWRITE_ENDPOINT ||
      'http://host.docker.internal/v1'
    ).replace(/\/+$/, '');

    const projectId = process.env.APPWRITE_PROJECT_ID;
    const apiKey = process.env.APPWRITE_API_KEY;
    const databaseId = process.env.APPWRITE_DATABASE_ID;

    const liveClassesCollectionId =
      process.env.APPWRITE_LIVE_CLASSES_COLLECTION_ID || 'live_classes';

    const enrollmentsCollectionId =
      process.env.APPWRITE_ENROLLMENTS_COLLECTION_ID || 'enrollments';

    const livekitApiKey = process.env.LIVEKIT_API_KEY;
    const livekitApiSecret = process.env.LIVEKIT_API_SECRET;

    log(`Appwrite endpoint: ${endpoint}`);
    log(`Project ID available: ${Boolean(projectId)}`);
    log(`API key available: ${Boolean(apiKey)}`);

    if (!projectId) {
      throw new Error('Appwrite Project ID is missing.');
    }

    if (!apiKey) {
      throw new Error('APPWRITE_API_KEY is missing.');
    }

    if (!databaseId) {
      throw new Error('APPWRITE_DATABASE_ID is missing.');
    }

    if (!livekitApiKey || !livekitApiSecret) {
      throw new Error('LiveKit credentials are missing.');
    }

    const jwt = req.headers['x-appwrite-user-jwt'];

    if (!jwt) {
      return res.json(
        { error: 'User session JWT is missing.' },
        401
      );
    }

    const body =
      typeof req.body === 'string'
        ? JSON.parse(req.body || '{}')
        : req.body || {};

    const { liveClassId, participantName } = body;

    if (!liveClassId) {
      return res.json(
        { error: 'liveClassId is required.' },
        400
      );
    }

    // Authenticated user client
    const userClient = new Client()
      .setEndpoint(endpoint)
      .setProject(projectId)
      .setJWT(jwt)
      .addHeader('Host', 'localhost');

    // Server-side client for reading classroom and enrollment documents
    const adminClient = new Client()
      .setEndpoint(endpoint)
      .setProject(projectId)
      .setKey(apiKey)
      .addHeader('Host', 'localhost');

    const account = new Account(userClient);
    const databases = new Databases(adminClient);

    const user = await account.get();

    log(`Authenticated user: ${user.$id}`);

    // Verify the classroom
    const liveClass = await databases.getDocument(
      databaseId,
      liveClassesCollectionId,
      liveClassId
    );

    if (liveClass.status !== 'live') {
      return res.json(
        { error: 'This class is no longer live.' },
        403
      );
    }

    if (!liveClass.roomName) {
      return res.json(
        { error: 'Live class room name is missing.' },
        400
      );
    }

    const isLecturer = liveClass.lecturerId === user.$id;

    let role = 'student';

    // Students must be enrolled in the course.
    if (!isLecturer) {
      const enrollments = await databases.listDocuments(
        databaseId,
        enrollmentsCollectionId,
        [
          Query.equal('studentId', user.$id),
          Query.equal('courseId', liveClass.courseId),
          Query.limit(1),
        ]
      );

      if (enrollments.documents.length === 0) {
        return res.json(
          { error: 'You are not enrolled in this course.' },
          403
        );
      }
    } else {
      role = 'lecturer';
    }

    /*
     * Both lecturers and enrolled students can publish audio.
     * Application-level lecturer approval is still enforced
     * inside AudioClassroom.
     *
     * Students do not receive roomAdmin privileges.
     */
    const canPublish = true;

    const accessToken = new AccessToken(
      livekitApiKey,
      livekitApiSecret,
      {
        identity: user.$id,
        name: participantName || user.name || 'Participant',
        metadata: JSON.stringify({
          role,
          courseId: liveClass.courseId,
        }),
        ttl: '2h',
      }
    );

    accessToken.addGrant({
      roomJoin: true,
      room: liveClass.roomName,
      canSubscribe: true,
      canPublish,
      canPublishData: true,
      roomAdmin: isLecturer,
    });

    const token = await accessToken.toJwt();

    log(
      `LiveKit token generated for ${user.$id}. ` +
      `Role: ${role}. Can publish: ${canPublish}`
    );

    return res.json({
      token,
      roomName: liveClass.roomName,
      role,
      canPublish,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : String(err);

    error(`LiveKit Function Error: ${message}`);

    return res.json(
      {
        error: 'Failed to generate LiveKit token.',
        details: message,
      },
      500
    );
  }
};
