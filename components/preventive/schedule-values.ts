/** Form values shared by the schedule form (client) and its screen (server). */
export interface ScheduleFormValues {
  location: string;
  assetId: string;
  name: string;
  category: string;
  priority: string;
  recurrence: string;
  intervalCount: string;
  intervalUnit: string;
  seasonMonths: string[];
  startsOn: string;
  endsOn: string;
  leadDays: string;
  contractorId: string;
  estimate: string;
  autoWorkOrder: boolean;
  checklist: string;
}

export const EMPTY_SCHEDULE: ScheduleFormValues = {
  location: "",
  assetId: "",
  name: "",
  category: "",
  priority: "normal",
  recurrence: "interval",
  intervalCount: "1",
  intervalUnit: "year",
  seasonMonths: [],
  startsOn: "",
  endsOn: "",
  leadDays: "14",
  contractorId: "",
  estimate: "",
  autoWorkOrder: false,
  checklist: "",
};
