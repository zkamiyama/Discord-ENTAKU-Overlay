/** Keep the existing machine-readable error code while reporting a bounded,
 * actionable explanation in the Dock. Do not include raw asset bytes. */
export class GaussianPlyDataError extends Error {
 constructor(readonly detail:string){super('GAUSSIAN_PLY_DATA_INVALID');}
}
