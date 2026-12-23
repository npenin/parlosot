/** Starts following the parameters of a function, and `this`: what each holds when the function is entered. */
import type { Node } from '../ast.js';
import { classNameOf, isSole, type ClassInfo, type Method } from '../class-info.js';
import type { CurrentState } from './current-state.js';
import type { Diagnostics } from './diagnostics.js';
import type { Locals } from './locals.js';

export class Parameters
{
    /** `method`: set when `fn` is one whose calls are followed. `constructedClass`: the class whose constructor `fn` is */
    constructor(private readonly fn: Node, private readonly method: Method | undefined, private readonly constructedClass: ClassInfo | undefined,
        private readonly classes: Map<string, ClassInfo>, private readonly locals: Locals, private readonly current: CurrentState, private readonly diagnostics: Diagnostics) { }

    declare(): void
    {
        for (const parameter of this.fn['parameters'] as Node[])
        {
            const className = classNameOf(this.classes, parameter['declaredType']);
            if (!className)
                continue;
            const local = this.locals.declare(parameter['name'], className);
            if (!local)
            {
                if (isSole(this.classes, className) && !parameter['borrow'])
                    this.diagnostics.report(`'${parameter['name']}' is declared twice: a '${className}' cannot be tracked under a reused name`, parameter['loc'] ?? this.fn['loc']);
                continue;
            }
            // a destructible value given by value is this function's to destroy
            if (isSole(this.classes, className) && !parameter['borrow'])
                local.declaration = parameter;
            else
                local.unknownOrigin = true;
            if (parameter['borrow'])
            {
                local.ref = true;
                this.current.setLoan(parameter['name'], { owners: new Set([`@${parameter['name']}`]), exclusive: parameter['borrow'] === 'exclusive' });
            }
        }
        // the constructor of a destructible class must not hand `this` out either
        const constructed = this.constructedClass?.sole ? [...this.classes].find(([, info]) => info === this.constructedClass)![0] : undefined;
        const self = this.method?.className ?? constructed;
        if (self)
        {
            const local = this.locals.declareThis(self);
            local.unknownOrigin = true;
            local.ref = true;
            this.current.setLoan('this', { owners: new Set(['@this']), exclusive: this.method ? this.method.exclusive : true });
        }
    }
}
