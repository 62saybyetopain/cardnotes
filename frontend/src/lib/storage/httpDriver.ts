// @depends-on ../../api.ts (httpApi)
// @depends-on ./driver.ts
import { httpApi } from "../../api";
import type { StorageDriver } from "./driver";

export class HttpDriver implements StorageDriver {
  getActivitySummary = httpApi.getActivitySummary;
  getActivityFlashback = httpApi.getActivityFlashback;
  listActivityPlans = httpApi.listActivityPlans;
  createActivityPlan = httpApi.createActivityPlan;
  patchActivityPlan = httpApi.patchActivityPlan;
  resetActivityPlan = httpApi.resetActivityPlan;
  resetAllActivityPlans = httpApi.resetAllActivityPlans;
  deleteActivityPlan = httpApi.deleteActivityPlan;
  listActivityTasks = httpApi.listActivityTasks;
  createActivityTask = httpApi.createActivityTask;
  patchActivityTask = httpApi.patchActivityTask;
  deleteActivityTask = httpApi.deleteActivityTask;
  createActivityRoutine = httpApi.createActivityRoutine;
  patchActivityRoutine = httpApi.patchActivityRoutine;
  toggleActivityRoutine = httpApi.toggleActivityRoutine;
  deleteActivityRoutine = httpApi.deleteActivityRoutine;
  listDueActivityReminders = httpApi.listDueActivityReminders;

  createCard = httpApi.createCard;
  getCard = httpApi.getCard;
  cardTitle = httpApi.cardTitle;
  cardTitles = httpApi.cardTitles;
  listAllCardTitles = httpApi.listAllCardTitles;
  patchCard = httpApi.patchCard;
  cardImpact = httpApi.cardImpact;
  deleteCard = httpApi.deleteCard;
  listCards = httpApi.listCards;

  putLink = httpApi.putLink;
  patchLink = httpApi.patchLink;
  deleteLink = httpApi.deleteLink;

  listTags = httpApi.listTags;
  createTag = httpApi.createTag;
  patchTag = httpApi.patchTag;
  addTagAlias = httpApi.addTagAlias;
  removeTagAlias = httpApi.removeTagAlias;
  resolveTag = httpApi.resolveTag;
  mergeTag = httpApi.mergeTag;
  deletePreview = httpApi.deletePreview;
  deleteTag = httpApi.deleteTag;
  assignTag = httpApi.assignTag;
  unassignTag = httpApi.unassignTag;

  listBoards = httpApi.listBoards;
  createBoard = httpApi.createBoard;
  renameBoard = httpApi.renameBoard;
  deleteBoard = httpApi.deleteBoard;
  boardDeletePreview = httpApi.boardDeletePreview;
  createBoardQuestion = httpApi.createBoardQuestion;
  patchBoardQuestion = httpApi.patchBoardQuestion;
  listArchivedQuestions = httpApi.listArchivedQuestions;
  boardQuestionPage = httpApi.boardQuestionPage;
  moveBoardQuestion = httpApi.moveBoardQuestion;
  listQuestionRelations = httpApi.listQuestionRelations;
  createQuestionRelation = httpApi.createQuestionRelation;
  deleteQuestionRelation = httpApi.deleteQuestionRelation;
  listAllQuestionRelations = httpApi.listAllQuestionRelations;
  createQuestionRelationsBatch = httpApi.createQuestionRelationsBatch;
  boardRecommendations = httpApi.boardRecommendations;
  getBoard = httpApi.getBoard;
  addToBoard = httpApi.addToBoard;
  patchBoardCards = httpApi.patchBoardCards;
  removeFromBoard = httpApi.removeFromBoard;
  createBoardGroup = httpApi.createBoardGroup;
  patchBoardGroup = httpApi.patchBoardGroup;
  deleteBoardGroup = httpApi.deleteBoardGroup;
  createBoardNote = httpApi.createBoardNote;
  patchBoardNote = httpApi.patchBoardNote;
  deleteBoardNote = httpApi.deleteBoardNote;
  createBoardSketchNode = httpApi.createBoardSketchNode;
  patchBoardSketchNodes = httpApi.patchBoardSketchNodes;
  patchBoardSketchNode = httpApi.patchBoardSketchNode;
  deleteBoardSketchNode = httpApi.deleteBoardSketchNode;
  createBoardSketchEdge = httpApi.createBoardSketchEdge;
  patchBoardSketchEdge = httpApi.patchBoardSketchEdge;
  deleteBoardSketchEdge = httpApi.deleteBoardSketchEdge;
  branchBoardSketchEdge = httpApi.branchBoardSketchEdge;
  batchCreateBoardSketch = httpApi.batchCreateBoardSketch;
  transferSketch = httpApi.transferSketch;
  addLiteratureToBoard = httpApi.addLiteratureToBoard;
  patchBoardLiterature = httpApi.patchBoardLiterature;
  removeLiteratureFromBoard = httpApi.removeLiteratureFromBoard;
  createBoardImage = httpApi.createBoardImage;
  patchBoardImage = httpApi.patchBoardImage;
  deleteBoardImage = httpApi.deleteBoardImage;
  putBoardImageLink = httpApi.putBoardImageLink;
  deleteBoardImageLink = httpApi.deleteBoardImageLink;

  syncExport = httpApi.syncExport;
  syncDiff = httpApi.syncDiff;
  syncApply = httpApi.syncApply;
  // 桌面專屬：Proxy 不再退回 httpApi，所以 HttpDriver 必須自己列出（Dexie 端是 fail-loud 存根）
  syncOverwrite = httpApi.syncOverwrite;
  syncSaveToFile = httpApi.syncSaveToFile;
  pickSystemFile = httpApi.pickSystemFile;
  writeCardFile = httpApi.writeCardFile;
  readCardFile = httpApi.readCardFile;
  listCardFileBackups = httpApi.listCardFileBackups;
  restoreCardFileBackup = httpApi.restoreCardFileBackup;

  uploadMedia = httpApi.uploadMedia;
  mediaInfo = httpApi.mediaInfo;
  cleanupMedia = httpApi.cleanupMedia;
  getConceptGraph = httpApi.getConceptGraph;

  listRelationPatterns = httpApi.listRelationPatterns;
  createRelationPattern = httpApi.createRelationPattern;
  patchRelationPattern = httpApi.patchRelationPattern;
  deleteRelationPattern = httpApi.deleteRelationPattern;
  getCardRelation = httpApi.getCardRelation;
  putCardRelation = httpApi.putCardRelation;
  deleteCardRelation = httpApi.deleteCardRelation;
  getRelationsReport = httpApi.getRelationsReport;

  listLiterature = httpApi.listLiterature;
  createLiterature = httpApi.createLiterature;
  getLiterature = httpApi.getLiterature;
  patchLiterature = httpApi.patchLiterature;
  literatureDeletePreview = httpApi.literatureDeletePreview;
  deleteLiterature = httpApi.deleteLiterature;
  listLiteratureCollections = httpApi.listLiteratureCollections;
  createLiteratureCollection = httpApi.createLiteratureCollection;
  renameLiteratureCollection = httpApi.renameLiteratureCollection;
  deleteLiteratureCollection = httpApi.deleteLiteratureCollection;
  addLiteratureToCollection = httpApi.addLiteratureToCollection;
  removeLiteratureFromCollection = httpApi.removeLiteratureFromCollection;
  listCardLiterature = httpApi.listCardLiterature;
  putCardLiterature = httpApi.putCardLiterature;
  patchLiteratureCitation = httpApi.patchLiteratureCitation;
  deleteLiteratureCitation = httpApi.deleteLiteratureCitation;

  listDailyStreams = httpApi.listDailyStreams;
  listDailyStreamsRange = httpApi.listDailyStreamsRange;
  createDailyStream = httpApi.createDailyStream;
  patchDailyStream = httpApi.patchDailyStream;
  unlockDailyStream = httpApi.unlockDailyStream;
  finishDailyStream = httpApi.finishDailyStream;
  reopenDailyStream = httpApi.reopenDailyStream;
  peekDailyStream = httpApi.peekDailyStream;
  convertDailyStream = httpApi.convertDailyStream;
  deleteDailyStream = httpApi.deleteDailyStream;
  bindDailyCard = httpApi.bindDailyCard;
  unbindDailyCard = httpApi.unbindDailyCard;
  listDailyChanges = httpApi.listDailyChanges;

  getMindMap = httpApi.getMindMap;
  patchMindMapTitle = httpApi.patchMindMapTitle;
  createMindNode = httpApi.createMindNode;
  patchMindNode = httpApi.patchMindNode;
  patchMindNodesCollapsed = httpApi.patchMindNodesCollapsed;
  moveMindNode = httpApi.moveMindNode;
  deleteMindNode = httpApi.deleteMindNode;

  listAnatomyPins = httpApi.listAnatomyPins;
  upsertAnatomyPin = httpApi.upsertAnatomyPin;
  deleteAnatomyPin = httpApi.deleteAnatomyPin;
  importAnatomyPins = httpApi.importAnatomyPins;
}