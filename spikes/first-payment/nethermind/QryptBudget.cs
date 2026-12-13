// Loaded into Nethermind.TxPool.Test to exercise the actual internal policy filter.
// This checks the work and state budgets only. It cannot predict gossip or inclusion.
using System;
using System.IO;
using System.Text.Json;
using Nethermind.Core;
using Nethermind.Core.Extensions;
using Nethermind.Logging;
using Nethermind.Serialization.Rlp;
using Nethermind.Specs.Forks;
using Nethermind.TxPool.Filters;
using NSubstitute;
using NUnit.Framework;

namespace Nethermind.TxPool.Test;

internal class QryptBudget
{
    private static AcceptTxResult Check(Transaction tx, TxPoolConfig config)
    {
        FrameTxVerifyGasFilter filter = new(config, LimboLogs.Instance.GetClassLogger<QryptBudget>());
        TxFilteringState state = new(tx, Substitute.For<IAccountStateProvider>(), Eip8141Prototype.Instance);
        return filter.Accept(tx, ref state, TxHandlingOptions.None);
    }

    [Test]
    public void SignedPaymentBudgets()
    {
        foreach (string file in JsonSerializer.Deserialize<string[]>(Environment.GetEnvironmentVariable("QRYPT_BUDGET_CASES")!)!)
        {
            using JsonDocument input = JsonDocument.Parse(File.ReadAllBytes(file));
            int count = 0;
            foreach (JsonElement step in input.RootElement.GetProperty("steps").EnumerateArray())
            {
                string expect = step.GetProperty("expect").GetString();
                if (expect is not ("first" or "send" or "rotate" or "failedRotation" or "overBudget")) continue;
                string name = step.GetProperty("name").GetString()!;
                byte[] raw = Bytes.FromHexString(step.GetProperty("raw").GetString()!);
                Transaction tx = Rlp.Decode<Transaction>(raw, RlpBehaviors.SkipTypedWrapping)!;
                ulong work = FrameTxValidation.ValidationWorkGas(tx);
                ulong state = FrameTxValidation.ValidationWorkStateGas(tx);
                var standard = Check(tx, new TxPoolConfig());
                var daisugi = Check(tx, new TxPoolConfig { FrameTxMaxVerifyGas = 500_000 });
                Assert.That(daisugi, Is.EqualTo(expect == "overBudget" ? AcceptTxResult.FrameTxVerifyGasTooHigh : AcceptTxResult.Accepted), name);
                Assert.That(standard, Is.EqualTo(work > 300_000 ? AcceptTxResult.FrameTxVerifyGasTooHigh : AcceptTxResult.Accepted), name);
                TestContext.Out.WriteLine($"QRYPT budget {name} work={work} state={state} default={standard == AcceptTxResult.Accepted} daisugi={daisugi == AcceptTxResult.Accepted}");
                count++;
            }
            Assert.That(count, Is.Positive, file);
        }
    }
}
