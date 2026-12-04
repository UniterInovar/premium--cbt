import "dotenv/config";
import { DatabaseSync } from "node:sqlite";
import { PrismaClient } from "@prisma/client";
import path from "node:path";

const CHUNK_SIZE = 500;

function toDate(val) {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val;
  return new Date(val);
}

async function insertInChunks(label, rows, insertFn) {
  if (rows.length === 0) {
    console.log(`- ${label}: 0 rows (skipped)`);
    return;
  }

  let processed = 0;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    await insertFn(chunk);
    processed += chunk.length;
    if (rows.length > CHUNK_SIZE) {
      console.log(`  ${label}: ${processed}/${rows.length}`);
    }
  }
  console.log(`✓ ${label}: migrated ${rows.length} rows`);
}

async function main() {
  const dbUrl = process.env.DATABASE_URL || "";
  if (!dbUrl.startsWith("postgres://") && !dbUrl.startsWith("postgresql://")) {
    console.error(
      "ERROR: DATABASE_URL must point to your PostgreSQL database (postgresql://...) before running this migration."
    );
    console.error('Current DATABASE_URL starts with:', dbUrl.slice(0, 20) || "(empty)");
    process.exit(1);
  }

  const sqlitePath = path.resolve(process.cwd(), "prisma", "dev.db");
  console.log(`Reading SQLite data from ${sqlitePath}...`);

  const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });
  const prisma = new PrismaClient();

  try {
    const examTypes = sqlite.prepare("SELECT id, name FROM ExamType").all();
    const subjects = sqlite.prepare("SELECT id, name, examTypeId FROM Subject").all();
    const topics = sqlite.prepare("SELECT id, name, subjectId FROM Topic").all();
    const questions = sqlite
      .prepare(
        "SELECT id, text, type, year, options, correctAnswer, explanation, examTypeId, subjectId, topicId, createdAt, updatedAt FROM Question"
      )
      .all()
      .map((r) => ({
        ...r,
        createdAt: toDate(r.createdAt) || new Date(),
        updatedAt: toDate(r.updatedAt) || new Date(),
      }));

    const theoryQuestions = sqlite
      .prepare(
        "SELECT id, text, section, year, sampleAnswer, sourceUrl, examTypeId, subjectId, topicId, createdAt, updatedAt FROM TheoryQuestion"
      )
      .all()
      .map((r) => ({
        ...r,
        createdAt: toDate(r.createdAt) || new Date(),
        updatedAt: toDate(r.updatedAt) || new Date(),
      }));

    const users = sqlite
      .prepare(
        "SELECT id, name, email, password, emailVerified, image, role, createdAt, updatedAt FROM User"
      )
      .all()
      .map((r) => ({
        ...r,
        emailVerified: toDate(r.emailVerified),
        createdAt: toDate(r.createdAt) || new Date(),
        updatedAt: toDate(r.updatedAt) || new Date(),
      }));

    const examHistories = sqlite
      .prepare(
        "SELECT id, userId, examType, subjects, score, total, timeTaken, createdAt FROM ExamHistory"
      )
      .all()
      .map((r) => ({
        ...r,
        createdAt: toDate(r.createdAt) || new Date(),
      }));

    console.log("Uploading records to PostgreSQL...");

    await insertInChunks("ExamType", examTypes, (data) =>
      prisma.examType.createMany({ data, skipDuplicates: true })
    );
    await insertInChunks("Subject", subjects, (data) =>
      prisma.subject.createMany({ data, skipDuplicates: true })
    );
    await insertInChunks("Topic", topics, (data) =>
      prisma.topic.createMany({ data, skipDuplicates: true })
    );
    await insertInChunks("Question", questions, (data) =>
      prisma.question.createMany({ data, skipDuplicates: true })
    );
    await insertInChunks("TheoryQuestion", theoryQuestions, (data) =>
      prisma.theoryQuestion.createMany({ data, skipDuplicates: true })
    );
    await insertInChunks("User", users, (data) =>
      prisma.user.createMany({ data, skipDuplicates: true })
    );
    await insertInChunks("ExamHistory", examHistories, (data) =>
      prisma.examHistory.createMany({ data, skipDuplicates: true })
    );

    const counts = {
      examTypes: await prisma.examType.count(),
      subjects: await prisma.subject.count(),
      topics: await prisma.topic.count(),
      questions: await prisma.question.count(),
      theoryQuestions: await prisma.theoryQuestion.count(),
      users: await prisma.user.count(),
      examHistories: await prisma.examHistory.count(),
    };
    console.log("\nMigration complete! PostgreSQL row counts:", counts);
  } finally {
    sqlite.close();
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
